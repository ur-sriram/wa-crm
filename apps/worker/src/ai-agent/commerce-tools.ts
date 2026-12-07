import {
  and,
  commerceSettings,
  createDb,
  customers,
  desc,
  eq,
  formatMoney,
  invoices,
  knowledgeEntries,
  or,
  orders,
  shoppingSessions,
  sql
  
} from "@workspace/db";
import type {ShoppingCartItem, Db } from "@workspace/db";
import { checkStock, getCatalogue, getProductDetails, searchProducts, validateSkuSelections } from "../commerce/catalog-service";
import { getCustomerProfileWithHistory, normalizeCustomerPhone, updateCustomerProfile } from "../commerce/customer-service";
import { formatWhatsappInvoiceText } from "../commerce/invoice-service";
import { calculateOrderFromItems, createOrderFromCart, getOrderDetail, MissingCustomerFieldsError } from "../commerce/order-service";
import { cancelOrderAndMaybeRefund, createPaymentQrForOrder, verifyOrderPaymentStatus } from "../commerce/payment-service";
import { syncDelhiveryTrackingForOrder } from "../commerce/shipment-service";
import { emitWorkspaceCommerceUpdate } from "../commerce/whatsapp-notify";
import { createMediaStorage } from "../lib/media-storage";
import { retrieveContext } from "./rag";
import type { AgentContext, ToolDefinition } from "./types";

function resolveCallerPhone(ctx: AgentContext, fallbackPhoneArg?: string): string | null {
  // Security: for live WhatsApp messages, ALWAYS pin identity to the verified sender
  // phone/JID so prompt injection cannot read or mutate another customer's CRM record.
  const verified = ctx.customerPhone || ctx.remoteJid;
  if (verified) return normalizeCustomerPhone(verified) ?? verified;
  if (fallbackPhoneArg) return normalizeCustomerPhone(fallbackPhoneArg) ?? fallbackPhoneArg;
  return null;
}

async function resolveShoppingSession(db: Db, ctx: AgentContext, customerId?: string | null) {
  const convId = ctx.conversationId || `direct:${resolveCallerPhone(ctx) ?? "anon"}`;
  let row = await db
    .select()
    .from(shoppingSessions)
    .where(and(eq(shoppingSessions.workspaceId, ctx.workspaceId), eq(shoppingSessions.conversationId, convId)))
    .get();

  if (!row) {
    const insertedSessions = await db
      .insert(shoppingSessions)
      .values({
        workspaceId: ctx.workspaceId,
        conversationId: convId,
        customerId: customerId ?? null,
        cartJson: [],
        stage: "browsing",
      })
      .onConflictDoNothing()
      .returning()
      .all();
    row = insertedSessions.at(0);
    if (!row) {
      row = await db
        .select()
        .from(shoppingSessions)
        .where(and(eq(shoppingSessions.workspaceId, ctx.workspaceId), eq(shoppingSessions.conversationId, convId)))
        .get();
    }
  } else if (customerId && !row.customerId) {
    await db
      .update(shoppingSessions)
      .set({ customerId, updatedAt: new Date() })
      .where(and(eq(shoppingSessions.id, row.id), eq(shoppingSessions.workspaceId, ctx.workspaceId)));
    row = { ...row, customerId };
  }
  return { convId, session: row! };
}

async function assertOrderOwnedByCaller(db: Db, ctx: AgentContext, orderIdOrNumber: string) {
  const detail = await getOrderDetail(db, ctx.workspaceId, orderIdOrNumber);
  if (!detail) return null;

  const callerPhone = resolveCallerPhone(ctx);
  if (callerPhone) {
    const owner = await db
      .select({ id: customers.id, phoneNumber: customers.phoneNumber })
      .from(customers)
      .where(and(eq(customers.id, detail.order.customerId), eq(customers.workspaceId, ctx.workspaceId)))
      .get();
    if (
      owner &&
      owner.phoneNumber !== callerPhone &&
      detail.order.customerPhoneSnapshot !== callerPhone &&
      detail.order.conversationId !== ctx.conversationId
    ) {
      throw new Error("This order does not belong to your WhatsApp account.");
    }
  }
  return detail;
}

function summarizeProduct(p: Awaited<ReturnType<typeof searchProducts>>[number]) {
  return {
    sku: p.sku,
    name: p.name,
    brand: p.brand,
    category: p.category,
    price: formatMoney(p.priceCents),
    priceInr: Number((p.priceCents / 100).toFixed(2)),
    mrpInr: p.originalPriceCents ? Number((p.originalPriceCents / 100).toFixed(2)) : null,
    stockQuantity: p.stockQuantity,
    stockStatus: p.stockStatus,
    description: p.description?.slice(0, 220) ?? null,
    hasVariants: p.hasVariants,
    variants: p.variants.slice(0, 8).map((v) => ({
      sku: v.sku,
      name: v.name,
      price: formatMoney(v.priceCents),
      priceInr: Number((v.priceCents / 100).toFixed(2)),
      stockQuantity: v.stockQuantity,
      stockStatus: v.stockStatus,
      attributes: v.attributes,
    })),
  };
}

export function buildCommerceTools(): ToolDefinition[] {
  return [
    {
      name: "get_customer_profile",
      description:
        "Retrieve the current WhatsApp customer's CRM profile (name, phone, delivery address, city, state, pincode, preferences, order count, recent orders, and missing fields). Always call before asking for personal details.",
      parameters: {
        type: "object",
        properties: {
          phone: { type: "string", description: "Optional phone override when testing outside WhatsApp." },
        },
        required: [],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const phone = resolveCallerPhone(ctx, typeof args.phone === "string" ? args.phone : undefined);
        if (!phone) {
          return JSON.stringify({ error: "Customer WhatsApp phone number could not be determined." });
        }
        const profile = await getCustomerProfileWithHistory(db, ctx.workspaceId, phone);
        if (!profile) {
          return JSON.stringify({ error: "Invalid phone format.", phone });
        }
        return JSON.stringify({
          customerId: profile.customer.id,
          name: profile.customer.name,
          phoneNumber: profile.customer.phoneNumber,
          deliveryContactPhone: profile.customer.deliveryContactPhone,
          deliveryAddress: profile.customer.deliveryAddress,
          city: profile.customer.city,
          state: profile.customer.state,
          pincode: profile.customer.pincode,
          landmark: profile.customer.landmark,
          preferences: profile.customer.preferences ?? {},
          totalOrders: profile.customer.totalOrders,
          totalSpend: formatMoney(profile.customer.totalSpendCents),
          missingFields: profile.missingFields,
          recentOrders: profile.recentOrders.map((o) => ({
            orderNumber: o.orderNumber,
            status: o.status,
            paymentStatus: o.paymentStatus,
            total: formatMoney(o.totalCents, o.currency),
          })),
        });
      },
    },
    {
      name: "update_customer_profile",
      description:
        "Save or update ONLY missing/updated CRM details for the current customer (name, deliveryAddress, deliveryContactPhone, city, state, pincode, landmark).",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Customer full name." },
          deliveryAddress: { type: "string", description: "Full street / door delivery address." },
          deliveryContactPhone: { type: "string", description: "Delivery phone number if different from WhatsApp." },
          city: { type: "string", description: "City / town name." },
          state: { type: "string", description: "State (e.g. Tamil Nadu)." },
          pincode: { type: "string", description: "6-digit postal PIN code." },
          landmark: { type: "string", description: "Nearby landmark." },
        },
        required: [],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const phone = resolveCallerPhone(ctx);
        if (!phone) return JSON.stringify({ error: "No verified customer phone in context." });
        const profile = await getCustomerProfileWithHistory(db, ctx.workspaceId, phone);
        if (!profile) return JSON.stringify({ error: "Could not resolve customer record." });

        const updated = await updateCustomerProfile(
          db,
          ctx.workspaceId,
          profile.customer.id,
          {
            name: typeof args.name === "string" ? args.name : undefined,
            deliveryAddress: typeof args.deliveryAddress === "string" ? args.deliveryAddress : undefined,
            deliveryContactPhone:
              typeof args.deliveryContactPhone === "string" ? args.deliveryContactPhone : undefined,
            city: typeof args.city === "string" ? args.city : undefined,
            state: typeof args.state === "string" ? args.state : undefined,
            pincode: typeof args.pincode === "string" ? args.pincode : undefined,
            landmark: typeof args.landmark === "string" ? args.landmark : undefined,
          },
          "agent",
          null,
        );
        return JSON.stringify({
          ok: true,
          name: updated.name,
          deliveryContactPhone: updated.deliveryContactPhone,
          deliveryAddress: updated.deliveryAddress,
          city: updated.city,
          state: updated.state,
          pincode: updated.pincode,
        });
      },
    },
    {
      name: "search_products",
      description:
        "Search the real product database by keyword, category/collection, brand, or max budget price in INR. Always call before claiming any product, price, or stock.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Product search term or SKU (e.g. hot box, water bottle, Milton)." },
          category: { type: "string", description: "Optional category or collection filter." },
          brand: { type: "string", description: "Optional brand filter." },
          maxPriceInr: { type: "string", description: "Optional max budget in INR rupees (number string)." },
          inStockOnly: { type: "string", description: "Set 'true' to restrict to in-stock products." },
        },
        required: [],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const maxPriceNum = args.maxPriceInr ? Number(args.maxPriceInr) : undefined;
        const results = await searchProducts(db, ctx.workspaceId, {
          query: typeof args.query === "string" ? args.query : undefined,
          category: typeof args.category === "string" ? args.category : undefined,
          brand: typeof args.brand === "string" ? args.brand : undefined,
          maxPriceCents:
            maxPriceNum !== undefined && Number.isFinite(maxPriceNum) && maxPriceNum > 0
              ? Math.round(maxPriceNum * 100)
              : undefined,
          inStockOnly: args.inStockOnly === true || args.inStockOnly === "true",
          limit: 8,
        });
        return JSON.stringify({
          count: results.length,
          products: results.map(summarizeProduct),
        });
      },
    },
    {
      name: "get_product_details",
      description:
        "Retrieve full details, brand, pricing, variants, and stock for a specific product by catalogue ID (e.g. PLS-0214) or merchant variant SKU (e.g. PMG28).",
      parameters: {
        type: "object",
        properties: {
          skuOrId: { type: "string", description: "Product catalogue ID (PLS-XXXX), variant SKU, or product UUID." },
        },
        required: ["skuOrId"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const id = String(args.skuOrId ?? "").trim();
        const details = await getProductDetails(db, ctx.workspaceId, id);
        if (!details) return JSON.stringify({ found: false, skuOrId: id });
        return JSON.stringify({
          found: true,
          product: summarizeProduct(details.product),
          matchedVariant: details.matchedVariant ?? null,
        });
      },
    },
    {
      name: "check_stock",
      description: "Check real-time stock quantity and availability for a SKU/product and optional quantity.",
      parameters: {
        type: "object",
        properties: {
          skuOrId: { type: "string", description: "Product SKU or variant SKU." },
          variantIdOrName: { type: "string", description: "Optional variant name/size if ambiguous." },
          quantity: { type: "string", description: "Requested quantity (defaults to 1)." },
        },
        required: ["skuOrId"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const qty = args.quantity ? Math.max(1, Number(args.quantity) || 1) : 1;
        const res = await checkStock(db, ctx.workspaceId, {
          skuOrId: String(args.skuOrId ?? ""),
          variantIdOrName: typeof args.variantIdOrName === "string" ? args.variantIdOrName : undefined,
          requestedQuantity: qty,
        });
        return JSON.stringify({
          found: res.found,
          stockStatus: res.stockStatus,
          availableQuantity: res.availableQuantity,
          requestedQuantity: res.requestedQuantity,
          canFulfill: res.canFulfill,
          needsVariantSelection: "needsVariantSelection" in res ? res.needsVariantSelection : false,
          message: res.message,
        });
      },
    },
    {
      name: "get_catalogue",
      description:
        "Retrieve store shopping mode, catalogue categories, featured in-stock items with SKUs, and enqueue the store catalogue PDF/file to send to the customer on WhatsApp.",
      parameters: {
        type: "object",
        properties: {
          category: { type: "string", description: "Optional category name filter." },
          attachCatalogueFile: {
            type: "string",
            description: "Set 'true' when customer asks for catalogue PDF/list so the file is attached on WhatsApp.",
          },
        },
        required: [],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const cat = await getCatalogue(db, ctx.workspaceId, {
          category: typeof args.category === "string" ? args.category : undefined,
          limit: 12,
          inStockOnly: true,
        });
        const attachFile = args.attachCatalogueFile !== "false" && args.attachCatalogueFile !== false;
        if (attachFile && cat.settings.catalogueMediaKey) {
          ctx.queuedMediaAttachments = ctx.queuedMediaAttachments ?? [];
          if (!ctx.queuedMediaAttachments.some((m) => m.mediaKey === cat.settings.catalogueMediaKey)) {
            ctx.queuedMediaAttachments.push({
              mediaKey: cat.settings.catalogueMediaKey,
              caption: `${cat.settings.storeName} — Product Catalogue`,
            });
          }
        }
        return JSON.stringify({
          shoppingMode: cat.settings.shoppingMode,
          storeName: cat.settings.storeName,
          skuPrefix: cat.settings.skuPrefix,
          catalogueIntro: cat.settings.catalogueTextIntro,
          catalogueFileAttached: Boolean(attachFile && cat.settings.catalogueMediaKey),
          categories: cat.categories,
          items: cat.items.map((p) => ({
            sku: p.sku,
            name: p.name,
            brand: p.brand,
            price: formatMoney(p.priceCents),
            stockQuantity: p.stockQuantity,
          })),
        });
      },
    },
    {
      name: "manage_cart",
      description:
        "Add, update, remove, clear, or inspect items in the customer's active shopping cart. Supports batch SKU text (e.g. 'PLS-0214, PLS-0345 x2') and validates real stock & variant resolution.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", description: "One of: add, set_qty, remove, clear, view" },
          skuOrTokens: {
            type: "string",
            description: "Single SKU or comma-separated catalogue SKUs with optional quantities (e.g. 'PLS-0214, PLS-0345 x2').",
          },
          variantIdOrName: { type: "string", description: "Optional variant name/size if selecting a variant." },
          quantity: { type: "string", description: "Quantity when adding or setting quantity for a single SKU." },
        },
        required: ["action"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const action = String(args.action ?? "view").toLowerCase();
        const phone = resolveCallerPhone(ctx);
        const profile = phone ? await getCustomerProfileWithHistory(db, ctx.workspaceId, phone) : null;
        const { session } = await resolveShoppingSession(db, ctx, profile?.customer.id);
        let cart: ShoppingCartItem[] = Array.isArray(session.cartJson) ? [...session.cartJson] : [];

        if (action === "clear") {
          cart = [];
          await db
            .update(shoppingSessions)
            .set({ cartJson: cart, stage: "browsing", pendingSummaryHash: null, updatedAt: new Date() })
            .where(eq(shoppingSessions.id, session.id));
          return JSON.stringify({ ok: true, cart: [], stage: "browsing" });
        }

        const issues: Array<Record<string, unknown>> = [];
        const rawSkuInput = typeof args.skuOrTokens === "string" ? args.skuOrTokens.trim() : "";

        if (action === "remove" && rawSkuInput) {
          const upper = rawSkuInput.toUpperCase();
          cart = cart.filter((c) => c.sku.toUpperCase() !== upper && c.productId !== rawSkuInput);
        } else if ((action === "add" || action === "set_qty") && rawSkuInput) {
          const singleQty = args.quantity ? Math.max(0, Math.floor(Number(args.quantity))) : undefined;
          const settingsRow = await db
            .select({ skuPrefix: commerceSettings.skuPrefix })
            .from(commerceSettings)
            .where(eq(commerceSettings.workspaceId, ctx.workspaceId))
            .get();
          const skuPrefix = settingsRow?.skuPrefix ?? "PLS";

          // Single explicit SKU with optional variant name vs comma/multi-SKU text
          const isMulti = /[,;\n]/.test(rawSkuInput);
          if (!isMulti && args.variantIdOrName) {
            const check = await checkStock(db, ctx.workspaceId, {
              skuOrId: rawSkuInput,
              variantIdOrName: String(args.variantIdOrName),
              requestedQuantity: singleQty && singleQty > 0 ? singleQty : 1,
            });
            if (!check.found || ("needsVariantSelection" in check && check.needsVariantSelection) || !check.canFulfill) {
              issues.push({ input: rawSkuInput, reason: check.message });
            } else {
              const targetSku = check.variant?.sku ?? check.product.sku;
              const qtyToUse = singleQty && singleQty > 0 ? singleQty : 1;
              const idx = cart.findIndex(
                (i) => i.productId === check.product.id && (i.variantId ?? null) === (check.variant?.id ?? null),
              );
              const nextQty = action === "set_qty" ? qtyToUse : (idx >= 0 ? cart[idx].quantity : 0) + qtyToUse;
              if (nextQty > check.availableQuantity) {
                issues.push({ input: targetSku, reason: `Only ${check.availableQuantity} available in stock.` });
              } else if (idx >= 0) {
                cart[idx] = { ...cart[idx], quantity: nextQty };
              } else {
                cart.push({
                  productId: check.product.id,
                  variantId: check.variant?.id ?? null,
                  sku: targetSku,
                  productName: check.product.name,
                  variantName: check.variant?.name ?? null,
                  quantity: nextQty,
                });
              }
            }
          } else {
            const tokens =
              !isMulti && singleQty !== undefined
                ? [{ sku: rawSkuInput.toUpperCase(), quantity: Math.max(1, singleQty) }]
                : rawSkuInput;
            const validated = await validateSkuSelections(db, ctx.workspaceId, tokens, skuPrefix);
            if (validated.length === 0) {
              issues.push({
                input: rawSkuInput,
                reason: "No valid SKU/Catalogue ID tokens found (expected format like PLS-0214 or PMG28).",
              });
            }
            for (const entry of validated) {
              if (entry.status === "resolved") {
                const targetSku = entry.variant?.sku ?? entry.product.sku;
                const avail = entry.variant ? entry.variant.stockQuantity : entry.product.stockQuantity;
                const idx = cart.findIndex(
                  (i) => i.productId === entry.product.id && (i.variantId ?? null) === (entry.variant?.id ?? null),
                );
                const nextQty =
                  action === "set_qty"
                    ? entry.quantity
                    : (idx >= 0 ? cart[idx].quantity : 0) + entry.quantity;
                if (nextQty > avail) {
                  issues.push({
                    input: entry.inputSku,
                    status: "insufficient_stock",
                    availableQuantity: avail,
                    requestedQuantity: nextQty,
                  });
                } else if (idx >= 0) {
                  cart[idx] = { ...cart[idx], quantity: nextQty };
                } else {
                  cart.push({
                    productId: entry.product.id,
                    variantId: entry.variant?.id ?? null,
                    sku: targetSku,
                    productName: entry.product.name,
                    variantName: entry.variant?.name ?? null,
                    quantity: nextQty,
                  });
                }
              } else if (entry.status === "ambiguous") {
                issues.push({
                  input: entry.inputSku,
                  status: "ambiguous",
                  productName: entry.product.name,
                  variants: entry.product.variants.map((v) => ({
                    sku: v.sku,
                    name: v.name,
                    price: formatMoney(v.priceCents),
                    stockQuantity: v.stockQuantity,
                  })),
                });
              } else {
                issues.push({
                  input: entry.inputSku,
                  status: entry.status,
                  availableQuantity: entry.availableQuantity ?? 0,
                });
              }
            }
          }
        }

        await db
          .update(shoppingSessions)
          .set({ cartJson: cart, updatedAt: new Date() })
          .where(eq(shoppingSessions.id, session.id));

        return JSON.stringify({ ok: issues.length === 0, cart, issues });
      },
    },
    {
      name: "calculate_order",
      description:
        "Compute the authoritative backend order summary (item prices, subtotal, delivery fee, tax, total) for the active cart + customer's delivery state. Never calculate prices yourself.",
      parameters: {
        type: "object",
        properties: {
          deliveryState: { type: "string", description: "Optional delivery state override (e.g. Tamil Nadu)." },
        },
        required: [],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const phone = resolveCallerPhone(ctx);
        const profile = phone ? await getCustomerProfileWithHistory(db, ctx.workspaceId, phone) : null;
        const { session } = await resolveShoppingSession(db, ctx, profile?.customer.id);

        if (!session.cartJson.length) {
          return JSON.stringify({ error: "Cart is empty. Add items before calculating order total." });
        }

        const deliveryState =
          (typeof args.deliveryState === "string" ? args.deliveryState : undefined) ??
          profile?.customer.state ??
          null;

        const calc = await calculateOrderFromItems(db, ctx.workspaceId, {
          items: session.cartJson.map((i) => ({
            productId: i.productId,
            variantId: i.variantId,
            sku: i.sku,
            quantity: i.quantity,
          })),
          deliveryState,
        });

        const summaryHash = `${calc.amounts.totalCents}:${calc.items.map((i) => `${i.sku}x${i.quantity}`).join(",")}`;
        await db
          .update(shoppingSessions)
          .set({
            stage: profile?.missingFields.length ? "collecting_customer" : "awaiting_confirmation",
            pendingSummaryHash: summaryHash,
            updatedAt: new Date(),
          })
          .where(eq(shoppingSessions.id, session.id));

        return JSON.stringify({
          summaryHash,
          items: calc.items.map((i) => ({
            sku: i.sku,
            name: i.variantName ? `${i.productName} (${i.variantName})` : i.productName,
            quantity: i.quantity,
            unitPrice: formatMoney(i.unitPriceCents, calc.currency),
            lineTotal: formatMoney(i.lineTotalCents, calc.currency),
          })),
          subtotal: formatMoney(calc.amounts.subtotalCents, calc.currency),
          discount: formatMoney(calc.amounts.discountCents, calc.currency),
          deliveryCharges: formatMoney(calc.amounts.deliveryChargeCents, calc.currency),
          tax: formatMoney(calc.amounts.taxCents, calc.currency),
          totalPayable: formatMoney(calc.amounts.totalCents, calc.currency),
          customer: profile
            ? {
                name: profile.customer.name,
                phone: profile.customer.deliveryContactPhone ?? profile.customer.phoneNumber,
                deliveryAddress: [
                  profile.customer.deliveryAddress,
                  profile.customer.city,
                  profile.customer.state,
                  profile.customer.pincode,
                ]
                  .filter(Boolean)
                  .join(", "),
                missingFields: profile.missingFields,
              }
            : null,
        });
      },
    },
    {
      name: "create_order",
      description:
        "Create the confirmed order, atomically reserve stock, and generate the invoice. ONLY call AFTER customer explicitly confirms the order summary.",
      parameters: {
        type: "object",
        properties: {
          confirmed: { type: "string", description: "Must be 'true' confirming explicit customer consent." },
          notes: { type: "string", description: "Optional order delivery notes." },
        },
        required: ["confirmed"],
      },
      async handler(args, ctx) {
        if (args.confirmed !== true && args.confirmed !== "true") {
          return JSON.stringify({
            error: "Customer confirmation is required before creating an order and generating the invoice.",
          });
        }
        const db = createDb(ctx.env.DB);
        const phone = resolveCallerPhone(ctx);
        if (!phone) return JSON.stringify({ error: "Customer phone is missing." });
        const profile = await getCustomerProfileWithHistory(db, ctx.workspaceId, phone);
        if (!profile) return JSON.stringify({ error: "Customer record not found." });

        const { convId, session } = await resolveShoppingSession(db, ctx, profile.customer.id);
        if (!session.cartJson.length) {
          if (session.activeOrderId) {
            const existing = await getOrderDetail(db, ctx.workspaceId, session.activeOrderId);
            if (existing) {
              return JSON.stringify({
                duplicate: true,
                orderNumber: existing.order.orderNumber,
                totalPayable: formatMoney(existing.order.totalCents, existing.order.currency),
                invoiceText: existing.invoice ? formatWhatsappInvoiceText(existing.invoice.snapshotJson) : null,
              });
            }
          }
          return JSON.stringify({ error: "Shopping cart is empty." });
        }

        const idemKey = `wa:${convId}:${session.pendingSummaryHash || session.cartJson.map((i) => `${i.sku}x${i.quantity}`).join(",")}`;
        try {
          const created = await createOrderFromCart(db, ctx.workspaceId, {
            customerId: profile.customer.id,
            conversationId: ctx.conversationId ?? null,
            waSessionId: ctx.waSessionId ?? null,
            items: session.cartJson.map((i) => ({
              productId: i.productId,
              variantId: i.variantId,
              sku: i.sku,
              quantity: i.quantity,
            })),
            notes: typeof args.notes === "string" ? args.notes : undefined,
            idempotencyKey: idemKey,
            actorType: "agent",
          });
          await emitWorkspaceCommerceUpdate(db, ctx.env, ctx.workspaceId, {
            orderId: created.order.id,
            action: "order.created",
            waSessionId: ctx.waSessionId ?? null,
            conversationId: ctx.conversationId ?? null,
          });
          return JSON.stringify({
            ok: true,
            duplicate: created.duplicate,
            orderId: created.order.id,
            orderNumber: created.order.orderNumber,
            status: created.order.status,
            paymentStatus: created.order.paymentStatus,
            totalPayable: formatMoney(created.order.totalCents, created.order.currency),
            invoiceNumber: created.invoice?.invoiceNumber ?? null,
            invoiceText: created.invoice ? formatWhatsappInvoiceText(created.invoice.snapshotJson) : null,
          });
        } catch (err) {
          if (err instanceof MissingCustomerFieldsError) {
            return JSON.stringify({ error: err.message, missingFields: err.missingFields });
          }
          return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
        }
      },
    },
    {
      name: "generate_invoice",
      description: "Fetch the formatted invoice summary for an existing confirmed order belonging to the customer.",
      parameters: {
        type: "object",
        properties: {
          orderNumberOrId: { type: "string", description: "Order number (e.g. PLS-ORD-...) or UUID." },
        },
        required: ["orderNumberOrId"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const detail = await assertOrderOwnedByCaller(db, ctx, String(args.orderNumberOrId ?? ""));
        if (!detail) return JSON.stringify({ error: "Order not found." });
        if (!detail.invoice) return JSON.stringify({ error: "Invoice has not been generated for this order yet." });
        return JSON.stringify({
          invoiceNumber: detail.invoice.invoiceNumber,
          orderNumber: detail.order.orderNumber,
          invoiceText: formatWhatsappInvoiceText(detail.invoice.snapshotJson),
        });
      },
    },
    {
      name: "create_payment_qr",
      description:
        "Generate a dynamic Stripe QR code and checkout link for a confirmed unpaid order and queue the QR PNG image to be sent on WhatsApp. ONLY call AFTER customer agrees to proceed with payment.",
      parameters: {
        type: "object",
        properties: {
          orderNumberOrId: { type: "string", description: "Confirmed order number or UUID." },
          customerApprovedPayment: {
            type: "string",
            description: "Must be 'true' confirming the customer wants to proceed with payment.",
          },
        },
        required: ["orderNumberOrId", "customerApprovedPayment"],
      },
      async handler(args, ctx) {
        if (args.customerApprovedPayment !== true && args.customerApprovedPayment !== "true") {
          return JSON.stringify({ error: "Ask customer for permission before generating the Stripe QR payment." });
        }
        const db = createDb(ctx.env.DB);
        const detail = await assertOrderOwnedByCaller(db, ctx, String(args.orderNumberOrId ?? ""));
        if (!detail) return JSON.stringify({ error: "Order not found." });

        const storage = createMediaStorage({
          DB: ctx.env.DB,
          B2_ENDPOINT: ctx.env.B2_ENDPOINT,
          B2_BUCKET: ctx.env.B2_BUCKET,
          B2_KEY_ID: ctx.env.B2_KEY_ID,
          B2_APPLICATION_KEY: ctx.env.B2_APPLICATION_KEY,
        });

        try {
          const res = await createPaymentQrForOrder(db, ctx.env, ctx.workspaceId, {
            orderIdOrNumber: detail.order.id,
            storage: {
              put: (key, bytes, contentType) =>
                storage.put(key, bytes, contentType ? { httpMetadata: { contentType } } : undefined),
            },
            actorType: "agent",
          });
          await emitWorkspaceCommerceUpdate(db, ctx.env, ctx.workspaceId, {
            orderId: res.order.id,
            action: "payment.qr_created",
            waSessionId: res.order.waSessionId,
            conversationId: res.order.conversationId,
          });

          if (res.payment.qrImageKey) {
            ctx.queuedMediaAttachments = ctx.queuedMediaAttachments ?? [];
            ctx.queuedMediaAttachments.push({
              mediaKey: res.payment.qrImageKey,
              caption: `Stripe Dynamic QR for Order ${res.order.orderNumber} (${formatMoney(res.order.totalCents, res.order.currency)})`,
            });
          }

          return JSON.stringify({
            ok: true,
            provider: "stripe",
            orderNumber: res.order.orderNumber,
            cfOrderId: res.payment.cfOrderId,
            amountPayable: formatMoney(res.order.totalCents, res.order.currency),
            qrImageAttached: Boolean(res.payment.qrImageKey),
            paymentUrl: res.payment.paymentUrl ?? res.payment.qrCodePayload ?? null,
            reused: res.reused,
          });
        } catch (err) {
          return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
        }
      },
    },
    {
      name: "verify_payment",
      description:
        "Verify real Stripe server-side payment status when customer asks about payment or claims they paid. NEVER trust chat claims without calling this.",
      parameters: {
        type: "object",
        properties: {
          orderNumberOrId: { type: "string", description: "Order number or UUID." },
        },
        required: ["orderNumberOrId"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const detail = await assertOrderOwnedByCaller(db, ctx, String(args.orderNumberOrId ?? ""));
        if (!detail) return JSON.stringify({ error: "Order not found." });
        try {
          const res = await verifyOrderPaymentStatus(db, ctx.env, ctx.workspaceId, {
            orderIdOrNumber: detail.order.id,
          });
          if (res.verifiedPaid) {
            await emitWorkspaceCommerceUpdate(db, ctx.env, ctx.workspaceId, {
              orderId: res.order.id,
              action: "payment.verified",
              waSessionId: res.order.waSessionId,
              conversationId: res.order.conversationId,
            });
          }
          return JSON.stringify({
            orderNumber: detail.order.orderNumber,
            orderStatus: res.orderStatus,
            paymentStatus: res.paymentStatus,
            verifiedPaid: res.verifiedPaid,
            newlyConfirmed: res.newlyConfirmed,
          });
        } catch (err) {
          return JSON.stringify({
            orderNumber: detail.order.orderNumber,
            orderStatus: detail.order.status,
            paymentStatus: detail.order.paymentStatus,
            verifiedPaid: detail.order.paymentStatus === "paid",
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    },
    {
      name: "get_order_status",
      description: "Get the latest verified status, payment status, items, and total for a customer's order.",
      parameters: {
        type: "object",
        properties: {
          orderNumberOrId: { type: "string", description: "Order number (optional; defaults to latest order)." },
        },
        required: [],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const requested = typeof args.orderNumberOrId === "string" ? args.orderNumberOrId.trim() : "";
        let targetId = requested;
        if (!targetId) {
          const phone = resolveCallerPhone(ctx);
          if (!phone) return JSON.stringify({ error: "Specify order number." });
          const profile = await getCustomerProfileWithHistory(db, ctx.workspaceId, phone);
          targetId = profile?.recentOrders[0]?.id ?? "";
          if (!targetId) return JSON.stringify({ error: "You have no orders yet." });
        }
        const detail = await assertOrderOwnedByCaller(db, ctx, targetId);
        if (!detail) return JSON.stringify({ error: "Order not found." });
        return JSON.stringify({
          orderNumber: detail.order.orderNumber,
          status: detail.order.status,
          paymentStatus: detail.order.paymentStatus,
          deliveryStatus: detail.order.deliveryStatus,
          total: formatMoney(detail.order.totalCents, detail.order.currency),
          items: detail.items.map((i) => ({
            sku: i.skuSnapshot,
            name: i.variantNameSnapshot ? `${i.productNameSnapshot} (${i.variantNameSnapshot})` : i.productNameSnapshot,
            quantity: i.quantity,
            lineTotal: formatMoney(i.lineTotalCents, detail.order.currency),
          })),
          trackingId: detail.order.trackingId,
          trackingUrl: detail.order.trackingUrl,
          courierName: detail.order.courierName,
        });
      },
    },
    {
      name: "get_tracking_details",
      description: "Retrieve verified courier tracking ID, tracking URL, and delivery status for an order.",
      parameters: {
        type: "object",
        properties: {
          orderNumberOrId: { type: "string", description: "Order number or UUID." },
        },
        required: ["orderNumberOrId"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const detail = await assertOrderOwnedByCaller(db, ctx, String(args.orderNumberOrId ?? ""));
        if (!detail) return JSON.stringify({ error: "Order not found." });
        let latestOrder = detail.order;
        let delhiveryLocation: string | undefined;
        let delhiveryStatusText: string | undefined;
        if (latestOrder.trackingId && latestOrder.courierName?.toLowerCase().includes("delhivery")) {
          try {
            const synced = await syncDelhiveryTrackingForOrder(db, ctx.env, ctx.workspaceId, {
              orderIdOrNumber: latestOrder.id,
              actorType: "agent",
            });
            latestOrder = synced.order;
            delhiveryLocation = synced.tracking.location;
            delhiveryStatusText = synced.tracking.statusText;
          } catch {
            // Fall back cleanly to the last persisted tracking state in D1.
          }
        }
        return JSON.stringify({
          orderNumber: latestOrder.orderNumber,
          status: latestOrder.status,
          deliveryStatus: latestOrder.deliveryStatus,
          courierName: latestOrder.courierName,
          trackingId: latestOrder.trackingId,
          trackingUrl: latestOrder.trackingUrl,
          delhiveryStatusText,
          delhiveryLocation,
          trackingAvailable: Boolean(latestOrder.trackingId || latestOrder.trackingUrl),
        });
      },
    },
    {
      name: "cancel_order",
      description:
        "Process customer order cancellation request. Expires Stripe session and releases stock if unpaid, or initiates Stripe refund for eligible pre-dispatch paid orders.",
      parameters: {
        type: "object",
        properties: {
          orderNumberOrId: { type: "string", description: "Order number or UUID." },
          reason: { type: "string", description: "Reason given by customer for cancellation." },
        },
        required: ["orderNumberOrId", "reason"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const detail = await assertOrderOwnedByCaller(db, ctx, String(args.orderNumberOrId ?? ""));
        if (!detail) return JSON.stringify({ error: "Order not found." });
        try {
          const res = await cancelOrderAndMaybeRefund(db, ctx.env, ctx.workspaceId, {
            orderIdOrNumber: detail.order.id,
            reason: String(args.reason || "Customer requested cancellation"),
            actorType: "agent",
            initiateRefund: true,
            overrideManagerApproval: false,
          });
          return JSON.stringify({
            cancelled: res.cancelled,
            refundInitiated: res.refundInitiated,
            requiresManagerApproval: res.requiresManagerApproval,
            status: res.order.status,
            paymentStatus: res.order.paymentStatus,
            message: res.message,
          });
        } catch (err) {
          return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
        }
      },
    },
    {
      name: "initiate_refund",
      description:
        "Initiate or check a Stripe refund for a paid cancelled/eligible order belonging to the customer.",
      parameters: {
        type: "object",
        properties: {
          orderNumberOrId: { type: "string", description: "Order number or UUID." },
          reason: { type: "string", description: "Refund reason." },
        },
        required: ["orderNumberOrId", "reason"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const detail = await assertOrderOwnedByCaller(db, ctx, String(args.orderNumberOrId ?? ""));
        if (!detail) return JSON.stringify({ error: "Order not found." });
        if (detail.refunds.length > 0) {
          return JSON.stringify({
            alreadyInitiated: true,
            refunds: detail.refunds.map((r) => ({
              cfRefundId: r.cfRefundId,
              status: r.status,
              amount: formatMoney(r.amountCents, detail.order.currency),
            })),
          });
        }
        try {
          const res = await cancelOrderAndMaybeRefund(db, ctx.env, ctx.workspaceId, {
            orderIdOrNumber: detail.order.id,
            reason: String(args.reason || "Customer refund request"),
            actorType: "agent",
            initiateRefund: true,
            overrideManagerApproval: false,
          });
          return JSON.stringify({
            cancelled: res.cancelled,
            refundInitiated: res.refundInitiated,
            requiresManagerApproval: res.requiresManagerApproval,
            message: res.message,
          });
        } catch (err) {
          return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
        }
      },
    },
    {
      name: "search_knowledge_base",
      description:
        "Search the store Knowledge Base (store address, business timings, delivery/shipping rules, return policy, cancellation/refund policy, warranty, FAQs).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Customer question or policy keyword." },
        },
        required: ["query"],
      },
      async handler(args, ctx) {
        const db = createDb(ctx.env.DB);
        const query = String(args.query ?? "").trim();
        const baseTokens = query
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length >= 3);
        const expanded = new Set(baseTokens);
        if (expanded.has("shop") || expanded.has("store") || expanded.has("location") || expanded.has("located")) {
          expanded.add("store");
          expanded.add("address");
        }
        if (expanded.has("hours") || expanded.has("open") || expanded.has("timings")) {
          expanded.add("timings");
        }
        const tokens = [...expanded].slice(0, 6);

        const cond =
          tokens.length > 0
            ? or(
                ...tokens.flatMap((t) => {
                  const pat = `%${t}%`;
                  return [
                    sql`lower(${knowledgeEntries.title}) LIKE ${pat}`,
                    sql`lower(${knowledgeEntries.content}) LIKE ${pat}`,
                    sql`lower(${knowledgeEntries.category}) LIKE ${pat}`,
                  ];
                }),
              )
            : undefined;

        const kbRows = await db
          .select({
            category: knowledgeEntries.category,
            title: knowledgeEntries.title,
            content: knowledgeEntries.content,
          })
          .from(knowledgeEntries)
          .where(and(eq(knowledgeEntries.workspaceId, ctx.workspaceId), eq(knowledgeEntries.enabled, true), cond))
          .orderBy(desc(knowledgeEntries.sortOrder))
          .limit(5)
          .all();

        const settingsRow = await db
          .select({
            storeName: commerceSettings.storeName,
            storeAddress: commerceSettings.storeAddress,
            supportPhone: commerceSettings.supportPhone,
            supportEmail: commerceSettings.supportEmail,
            storeWebsite: commerceSettings.storeWebsite,
          })
          .from(commerceSettings)
          .where(eq(commerceSettings.workspaceId, ctx.workspaceId))
          .get();

        let vectorHits: Array<{ source: string; text: string }> = [];
        try {
          const chunks = await retrieveContext(ctx.env, ctx.config, query);
          vectorHits = chunks.map((c) => ({ source: c.source, text: c.text }));
        } catch {
          // Vectorize unavailable in unit test environments; structured D1 entries cover all policies.
        }

        return JSON.stringify({
          storeInfo: settingsRow ?? null,
          entries: kbRows,
          vectorContext: vectorHits,
        });
      },
    },
  ];
}

export function registerCommerceTools(registry: { register: (t: ToolDefinition) => void }): void {
  for (const tool of buildCommerceTools()) {
    registry.register(tool);
  }
}
