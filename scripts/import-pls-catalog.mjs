#!/usr/bin/env node
/**
 * Imports the real PLS Super Bazar datasets from `docs/files/` into D1:
 *  - `plsshope_products.json` (612 products: price, compare-at price, image_url, product_url)
 *  - `plsshope_collections.csv` (35 store collections)
 *  - `PLS_Super_Bazar_Product_Catalogue_2026-12-06.pdf` (PLS-0001..PLS-0612 SKUs, divisions, categories, variants)
 *  - `plsshope_ai_customer_support_knowledge_base.md` (store policies, shipping, return/unboxing rules, FAQs)
 *
 * Usage:
 *   node scripts/import-pls-catalog.mjs [--local | --remote] [--workspace <id>] [--dry-run]
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import crypto from "node:crypto";

const ROOT = resolve(import.meta.dirname, "..");
const DOCS_DIR = join(ROOT, "docs", "files");
const WEB_DIR = join(ROOT, "apps", "web");

const args = process.argv.slice(2);
const isRemote = args.includes("--remote");
const dryRun = args.includes("--dry-run");
const wsFlagIdx = args.indexOf("--workspace");
const explicitWorkspaceId = wsFlagIdx >= 0 ? args[wsFlagIdx + 1] : null;

function sqlStr(v) {
  if (v === null || v === undefined) return "NULL";
  return `'${String(v).replace(/'/g, "''")}'`;
}

function stableId(seed) {
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 24);
}

function normalizeTitle(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function inferBrand(title) {
  const known = [
    "Prestige",
    "Milton",
    "Cello",
    "Pigeon",
    "Hawkins",
    "Butterfly",
    "Preethi",
    "Bajaj",
    "Borosil",
    "Signoraware",
    "Tupperware",
    "Murugan",
    "PLS MERIVA",
    "Apex",
    "Nayasa",
    "Premier",
    "Vidiem",
  ];
  for (const b of known) {
    if (new RegExp(`\\b${b}\\b`, "i").test(title)) return b;
  }
  return null;
}

function inferCategoryFromTitle(title) {
  const t = title.toLowerCase();
  if (/cooker|kadai|tawa|frypan|pan\b|handi|idli|cookware|steamer|biriyani|appam|puttu/.test(t)) {
    return "Kitchen Cookware & Pressure Cookers";
  }
  if (/bottle|flask|casserole|hot box|tiffin|lunch|sipper/.test(t)) {
    return "Flasks, Bottles & Hot Boxes";
  }
  if (/mixie|mixer|grinder|kettle|induction|toaster|appliance|fan|iron|juicer/.test(t)) {
    return "Small Kitchen Appliances";
  }
  if (/container|jar|rack|basket|organizer|tray|box|storage/.test(t)) {
    return "Kitchen Storage & Organizers";
  }
  if (/pooja|brass|lamp|diya|agarbatti|bell|kalash/.test(t)) {
    return "Pooja & Home Essentials";
  }
  if (/glass|cup|mug|plate|bowl|spoon|cutlery|dining/.test(t)) {
    return "Serveware & Dining";
  }
  return "Home & Kitchen Essentials";
}

function parseCollectionsCsv(filePath) {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.replace(/^"|"$/g, "").trim());
    if (cols[0]) {
      out.push({ title: cols[0], handle: cols[1] || cols[0].toLowerCase().replace(/\s+/g, "-") });
    }
  }
  return out;
}

async function parsePdfCatalogue(pdfPath) {
  const byTitle = new Map();
  if (!existsSync(pdfPath)) return byTitle;

  const pdfjs = await import(
    pathToFileURL(join(WEB_DIR, "node_modules", "pdfjs-dist", "legacy", "build", "pdf.mjs")).href
  );
  const data = new Uint8Array(readFileSync(pdfPath));
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;

  // Section 5 ("Variant, price and availability register") starts around page 173,
  // but we scan all pages for clean PLS-XXXX register headers and variant bullets.
  const fullTextChunks = [];
  for (let p = 170; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    fullTextChunks.push(tc.items.map((it) => it.str).join("\n"));
  }
  const registerText = fullTextChunks.join("\n");

  const blocks = registerText.split(/(?=PLS-\d{4}\s*·)/);
  for (const block of blocks) {
    const headerMatch = block.match(/^(PLS-\d{4})\s*·\s*([^\n•]+)/);
    if (!headerMatch) continue;
    const sku = headerMatch[1].toUpperCase();
    // Join wrapped title lines before the first variant bullet
    const preBullet = block.slice(headerMatch[1].length).replace(/^\s*·\s*/, "").split(/\n\s*•\s*/)[0];
    const title = preBullet.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();

    const variants = [];
    const bulletParts = block.split(/\n\s*•\s*/).slice(1);
    for (const part of bulletParts) {
      const flat = part.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
      if (!flat || /^Product page:/i.test(flat)) continue;
      const vMatch = flat.match(/^(.+?)\s*—\s*₹\s*([\d,]+(?:\.\d+)?)\s*—\s*(Available|Unavailable)\s+in snapshot(?:\s*\|\s*SKU\s*([A-Z0-9_-]+))?/i);
      if (vMatch) {
        variants.push({
          name: vMatch[1].trim(),
          priceCents: Math.round(Number(vMatch[2].replace(/,/g, "")) * 100),
          available: vMatch[3].toLowerCase() === "available",
          variantSku: vMatch[4]?.trim() || null,
        });
      }
    }

    byTitle.set(normalizeTitle(title), { sku, title, variants });
  }

  return byTitle;
}

function buildKnowledgeEntries(workspaceId) {
  const kbPath = join(DOCS_DIR, "plsshope_ai_customer_support_knowledge_base.md");
  const raw = existsSync(kbPath) ? readFileSync(kbPath, "utf8") : "";

  const entries = [
    {
      category: "business_intro",
      title: "About PLS Super Bazar",
      content:
        "PLS Super Bazar (plsshope.com) is a trusted retail homeware, kitchenware, cookware, and daily essentials supermarket based in Sivananda Colony, Coimbatore, Tamil Nadu.",
      sortOrder: 100,
    },
    {
      category: "store_address",
      title: "Store Address & Customer Support Contacts",
      content:
        "Address: 1G, Near Pudupalam Bus Stop, Sivananda Colony, Coimbatore – 641012, Tamil Nadu, India. Support Phone / WhatsApp: +91 85248 78666. Email: plsshopecustomercare@gmail.com. Website: https://www.plsshope.com/",
      sortOrder: 95,
    },
    {
      category: "delivery_policy",
      title: "Shipping & Free Delivery Policy",
      content:
        "Free shipping is available on orders above ₹999 within Tamil Nadu only. Standard courier charges apply to orders below ₹999 or deliveries outside Tamil Nadu. Dispatch usually occurs within 1-2 business days after verified payment.",
      sortOrder: 90,
    },
    {
      category: "return_policy",
      title: "Return, Damage & Mandatory Unboxing Video Policy",
      content:
        "Physical damage, wrong item, or missing parts must be reported within 24–48 hours of delivery with a continuous, unedited package-opening (unboxing) video clearly showing the shipping label and seal.",
      sortOrder: 85,
    },
    {
      category: "cancellation_policy",
      title: "Order Cancellation Rules",
      content:
        "Orders can be cancelled before payment at any time (releasing reserved stock immediately). Paid orders can be cancelled before packing/dispatch; once packed or shipped, cancellation requires manager review.",
      sortOrder: 80,
    },
    {
      category: "refund_policy",
      title: "Refund Processing Timeline",
      content:
        "Approved refunds for online/QR orders are initiated directly via Stripe back to the customer's original payment method and typically credit within 5–7 business days.",
      sortOrder: 75,
    },
    {
      category: "payment_methods",
      title: "Accepted Payment Methods (Stripe Dynamic QR & Link)",
      content:
        "Orders placed via WhatsApp are paid using our official Stripe Dynamic QR code and checkout link (supports cards, wallets, and UPI where enabled). Payment is verified automatically in real time.",
      sortOrder: 70,
    },
  ];

  // Parse all ### Q/A FAQ headings from plsshope_ai_customer_support_knowledge_base.md
  const faqMatches = raw.matchAll(/^###\s+([^\n]+\?)\r?\n+([^\n#][^\n]*(?:\r?\n(?!###|##)[^\n]+)*)/gm);
  let faqIdx = 0;
  for (const m of faqMatches) {
    faqIdx++;
    entries.push({
      category: "faq",
      title: m[1].trim(),
      content: m[2].replace(/\s+/g, " ").trim(),
      sortOrder: Math.max(10, 65 - faqIdx),
    });
  }

  return entries.map((e, i) => ({
    ...e,
    id: `pls_kb_${stableId(`${workspaceId}:${e.category}:${e.title}`)}`,
    docId: `kb:${workspaceId}:pls-${i + 1}`,
  }));
}

function resolveTargetWorkspaceId() {
  if (explicitWorkspaceId) return explicitWorkspaceId;
  const targetFlag = isRemote ? "--remote" : "--local";
  try {
    const out = execFileSync(
      "npx",
      ["wrangler", "d1", "execute", "whatsapp-ai", targetFlag, "--json", "--command", '"SELECT id FROM organization LIMIT 1"'],
      { cwd: WEB_DIR, encoding: "utf8", shell: process.platform === "win32" },
    );
    const parsed = JSON.parse(out);
    const id = parsed?.[0]?.results?.[0]?.id;
    if (id) return id;
  } catch {
    // Fallback if wrangler returns non-json banner before JSON
  }
  return "pls_super_bazar_ws";
}

async function main() {
  const productsJson = JSON.parse(readFileSync(join(DOCS_DIR, "plsshope_products.json"), "utf8"));
  const jsonItems = Array.isArray(productsJson) ? productsJson : productsJson.products || [];
  const collections = parseCollectionsCsv(join(DOCS_DIR, "plsshope_collections.csv"));
  const pdfPath = join(DOCS_DIR, "PLS_Super_Bazar_Product_Catalogue_2026-12-06.pdf");
  const pdfRegister = await parsePdfCatalogue(pdfPath);

  const workspaceId = dryRun ? explicitWorkspaceId || "ws_preview" : resolveTargetWorkspaceId();
  const stmts = [];
  const catalogueMediaKey = `${workspaceId}/templates/pls-super-bazar-catalogue.pdf`;
  const catalogueAssetId = `pls_cat_media_${stableId(workspaceId)}`;

  // Store the catalogue PDF directly in D1 media_blobs + media_assets (Media Gallery)
  // and pre-link commerce_settings.catalogue_media_key so zero manual setup is required.
  let pdfChunkCount = 0;
  if (existsSync(pdfPath)) {
    const pdfBytes = readFileSync(pdfPath);
    // Keep each SQL INSERT safely below D1's 100 KB per-statement limit on --remote.
    const chunkBytes = 64 * 1024;
    stmts.push(`DELETE FROM media_blobs WHERE media_key = ${sqlStr(catalogueMediaKey)};`);
    for (let offset = 0; offset < pdfBytes.length; offset += chunkBytes) {
      const slice = pdfBytes.subarray(offset, offset + chunkBytes);
      stmts.push(
        `INSERT INTO media_blobs (media_key, chunk_index, mime_type, data_base64, byte_length)
         VALUES (${sqlStr(catalogueMediaKey)}, ${pdfChunkCount}, 'application/pdf', ${sqlStr(slice.toString("base64"))}, ${slice.length});`,
      );
      pdfChunkCount++;
    }
    stmts.push(
      `INSERT INTO media_assets (id, workspace_id, media_key, media_mime, media_type, file_name, file_size_bytes)
       VALUES (${sqlStr(catalogueAssetId)}, ${sqlStr(workspaceId)}, ${sqlStr(catalogueMediaKey)}, 'application/pdf', 'document', 'PLS_Super_Bazar_Product_Catalogue_2026-12-06.pdf', ${pdfBytes.length})
       ON CONFLICT(id) DO UPDATE SET media_key = excluded.media_key, file_size_bytes = excluded.file_size_bytes;`,
    );
  }

  // Ensure workspace defaults & commerce settings
  stmts.push(
    `INSERT INTO commerce_settings (workspace_id, store_name, store_address, support_phone, support_email, store_website, sku_prefix, order_prefix, currency, country_code, tax_rate_bps, delivery_fee_cents, free_delivery_threshold_cents, free_delivery_states_json, catalogue_media_key, shopping_mode, upi_enabled, payment_gateway, stripe_env)
     VALUES (${sqlStr(workspaceId)}, 'PLS Super Bazar', '1G, Near Pudupalam Bus Stop, Sivananda Colony, Coimbatore – 641012, Tamil Nadu, India', '+91 85248 78666', 'plsshopecustomercare@gmail.com', 'https://www.plsshope.com/', 'PLS', 'PLS-ORD', 'INR', '91', 0, 6000, 99900, '["Tamil Nadu"]', ${sqlStr(existsSync(pdfPath) ? catalogueMediaKey : null)}, 'hybrid', 1, 'stripe', 'test')
     ON CONFLICT(workspace_id) DO UPDATE SET store_name = excluded.store_name, store_address = excluded.store_address, support_phone = excluded.support_phone, support_email = excluded.support_email, free_delivery_threshold_cents = excluded.free_delivery_threshold_cents, free_delivery_states_json = excluded.free_delivery_states_json, catalogue_media_key = COALESCE(commerce_settings.catalogue_media_key, excluded.catalogue_media_key), payment_gateway = 'stripe';`,
  );

  let productCount = 0;
  let variantCount = 0;

  for (let idx = 0; idx < jsonItems.length; idx++) {
    const item = jsonItems[idx];
    const normName = normalizeTitle(item.product_name);
    const pdfEntry = pdfRegister.get(normName);

    const sku = pdfEntry?.sku || `PLS-${String(idx + 1).padStart(4, "0")}`;
    const productId = `pls_prod_${stableId(`${workspaceId}:${sku}`)}`;
    const priceCents = Math.max(0, Math.round((Number(item.current_price_inr) || 0) * 100));
    const originalPriceCents = item.compare_at_price_inr
      ? Math.round(Number(item.compare_at_price_inr) * 100)
      : null;
    const category = inferCategoryFromTitle(item.product_name);
    const brand = inferBrand(item.product_name);

    const pdfVariants = pdfEntry?.variants || [];
    const hasVariants = pdfVariants.length > 1;
    const anyAvailable = pdfVariants.length > 0 ? pdfVariants.some((v) => v.available) : true;
    const productStock = hasVariants
      ? pdfVariants.reduce((sum, v) => sum + (v.available ? 15 : 0), 0)
      : anyAvailable
        ? 25
        : 0;
    const productStatus = productStock > 0 ? "active" : "unavailable";

    stmts.push(
      `INSERT INTO products (id, workspace_id, sku, name, category, collections_json, brand, description, price_cents, original_price_cents, stock_quantity, low_stock_threshold, image_url, product_url, status, has_variants)
       VALUES (${sqlStr(productId)}, ${sqlStr(workspaceId)}, ${sqlStr(sku)}, ${sqlStr(item.product_name)}, ${sqlStr(category)}, ${sqlStr(JSON.stringify(collections.slice(0, 1).map((c) => c.title)))}, ${sqlStr(brand)}, ${sqlStr(item.display_price || item.product_name)}, ${priceCents}, ${originalPriceCents ?? "NULL"}, ${productStock}, 5, ${sqlStr(item.image_url)}, ${sqlStr(item.product_url)}, ${sqlStr(productStatus)}, ${hasVariants ? 1 : 0})
       ON CONFLICT(workspace_id, sku) DO UPDATE SET name = excluded.name, price_cents = excluded.price_cents, original_price_cents = excluded.original_price_cents, image_url = excluded.image_url, product_url = excluded.product_url, has_variants = excluded.has_variants;`,
    );
    productCount++;

    if (hasVariants) {
      for (let vIdx = 0; vIdx < pdfVariants.length; vIdx++) {
        const v = pdfVariants[vIdx];
        const vSku = v.variantSku || `${sku}-V${vIdx + 1}`;
        const vId = `pls_var_${stableId(`${workspaceId}:${vSku}:${v.name}`)}`;
        const vStock = v.available ? 15 : 0;
        const vStatus = v.available ? "active" : "unavailable";
        stmts.push(
          `INSERT INTO product_variants (id, workspace_id, product_id, sku, name, price_cents, stock_quantity, low_stock_threshold, status, position)
           VALUES (${sqlStr(vId)}, ${sqlStr(workspaceId)}, ${sqlStr(productId)}, ${sqlStr(vSku)}, ${sqlStr(v.name)}, ${v.priceCents}, ${vStock}, 3, ${sqlStr(vStatus)}, ${vIdx})
           ON CONFLICT(workspace_id, sku) DO UPDATE SET name = excluded.name, price_cents = excluded.price_cents, stock_quantity = excluded.stock_quantity, status = excluded.status;`,
        );
        variantCount++;
      }
    }
  }

  const kbEntries = buildKnowledgeEntries(workspaceId);
  for (const kb of kbEntries) {
    stmts.push(
      `INSERT INTO knowledge_entries (id, workspace_id, category, title, content, doc_id, enabled, sort_order)
       VALUES (${sqlStr(kb.id)}, ${sqlStr(workspaceId)}, ${sqlStr(kb.category)}, ${sqlStr(kb.title)}, ${sqlStr(kb.content)}, ${sqlStr(kb.docId)}, 1, ${kb.sortOrder})
       ON CONFLICT(workspace_id, doc_id) DO UPDATE SET title = excluded.title, content = excluded.content, category = excluded.category, sort_order = excluded.sort_order;`,
    );
  }

  console.log(
    `[import-pls-catalog] Parsed ${productCount} products, ${variantCount} variants, ${collections.length} collections, ${kbEntries.length} knowledge entries (PDF matches: ${pdfRegister.size}, catalogue chunks: ${pdfChunkCount}).`,
  );

  if (dryRun) {
    console.log("[import-pls-catalog] Dry run complete; no DB mutations executed.");
    return;
  }

  const tmpDir = mkdtempSync(join(tmpdir(), "pls-import-"));
  const targetFlag = isRemote ? "--remote" : "--local";
  // Split SQL into bounded batches (~900 KB / 150 statements max) so large PDF chunks execute safely in remote D1.
  const batches = [];
  let curBatch = [];
  let curBytes = 0;
  for (const s of stmts) {
    const sBytes = Buffer.byteLength(s, "utf8");
    if (curBatch.length > 0 && (curBatch.length >= 150 || curBytes + sBytes > 900_000)) {
      batches.push(curBatch);
      curBatch = [];
      curBytes = 0;
    }
    curBatch.push(s);
    curBytes += sBytes;
  }
  if (curBatch.length > 0) batches.push(curBatch);

  for (let i = 0; i < batches.length; i++) {
    const chunk = batches[i];
    const sqlFile = join(tmpDir, `pls_import_${i}.sql`);
    writeFileSync(sqlFile, chunk.join("\n") + "\n", "utf8");
    console.log(`[import-pls-catalog] Executing batch ${i + 1}/${batches.length} (${chunk.length} statements)...`);
    execFileSync("npx", ["wrangler", "d1", "execute", "whatsapp-ai", targetFlag, "--file", sqlFile], {
      cwd: WEB_DIR,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  }
  console.log(`[import-pls-catalog] Imported successfully into ${targetFlag} D1 (workspace=${workspaceId}).`);
}

main().catch((err) => {
  console.error("[import-pls-catalog] Failed:", err);
  process.exit(1);
});
