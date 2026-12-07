import type { DeliveryStatus, OrderStatus } from "@workspace/db";

export type DelhiveryMode = "test" | "live";

export interface DelhiveryEnv {
  DELHIVERY_API_TOKEN?: string;
  DELHIVERY_STAGING_API_TOKEN?: string;
  DELHIVERY_PICKUP_LOCATION?: string;
}

export interface DelhiveryConfig {
  token?: string;
  stagingToken?: string;
  mode: DelhiveryMode;
  pickupLocation?: string;
  fetchFn?: typeof fetch;
}

export interface DelhiveryServiceabilityResult {
  serviceable: boolean;
  pincode: string;
  city?: string;
  stateCode?: string;
  codAllowed?: boolean;
  prepaidAllowed?: boolean;
  remark?: string;
}

export interface DelhiveryCreateShipmentResult {
  waybill: string;
  trackingUrl: string;
  courierName: string;
  mode: DelhiveryMode;
  simulated: boolean;
  statusText: string;
  serviceability?: DelhiveryServiceabilityResult | null;
}

export interface DelhiveryScanEntry {
  scan: string;
  location: string;
  time: string;
}

export interface DelhiveryTrackingResult {
  waybill: string;
  trackingUrl: string;
  statusText: string;
  subStatus?: string;
  instructions?: string;
  location?: string;
  updatedAt?: string;
  mappedOrderStatus: OrderStatus;
  mappedDeliveryStatus: DeliveryStatus;
  simulated: boolean;
  scans: DelhiveryScanEntry[];
}

export const DELHIVERY_STAGING_BASE = "https://staging-express.delhivery.com";
export const DELHIVERY_PROD_BASE = "https://track.delhivery.com";
const TEST_WAYBILL_PREFIX = "4491";

export function resolveDelhiveryConfig(
  env: DelhiveryEnv,
  options?: {
    mode?: DelhiveryMode;
    pickupLocation?: string | null;
    fetchFn?: typeof fetch;
  },
): DelhiveryConfig {
  return {
    token: env.DELHIVERY_API_TOKEN?.trim() || undefined,
    stagingToken: env.DELHIVERY_STAGING_API_TOKEN?.trim() || undefined,
    mode: options?.mode ?? "test",
    pickupLocation:
      options?.pickupLocation?.trim() ||
      env.DELHIVERY_PICKUP_LOCATION?.trim() ||
      undefined,
    fetchFn: options?.fetchFn,
  };
}

export function buildDelhiveryTrackingUrl(waybill: string): string {
  return `https://www.delhivery.com/track/package/${encodeURIComponent(waybill.trim())}`;
}

export function extractIndianPincode(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = text.match(/\b([1-9]\d{5})\b/);
  return match ? match[1] : null;
}

export function isSimulatedTestWaybill(waybill: string | null | undefined): boolean {
  const cleaned = waybill?.trim() ?? "";
  return /^4491\d{10}$/.test(cleaned);
}

export function generateTestWaybill(orderId: string, forceNew = false): string {
  const seed = forceNew ? `${orderId}:${crypto.randomUUID()}` : orderId;
  let hashA = 2166136261;
  let hashB = 1315423911;
  for (let i = 0; i < seed.length; i++) {
    hashA = Math.imul(hashA ^ seed.charCodeAt(i), 16777619) >>> 0;
    hashB = Math.imul(hashB ^ seed.charCodeAt(i), 2654435761) >>> 0;
  }
  const suffix = `${String(hashA).padStart(10, "0").slice(-5)}${String(hashB).padStart(10, "0").slice(-5)}`;
  return `${TEST_WAYBILL_PREFIX}${suffix}`;
}

export function mapDelhiveryStatus(
  statusText: string | null | undefined,
  subStatus?: string | null,
): { orderStatus: OrderStatus; deliveryStatus: DeliveryStatus } {
  const primary = (statusText ?? "").toLowerCase();
  const combined = `${primary} ${subStatus ?? ""}`.toLowerCase();
  if (primary.includes("deliver") && !primary.includes("out for") && !primary.includes("undeliver")) {
    return { orderStatus: "delivered", deliveryStatus: "delivered" };
  }
  if (combined.includes("out for delivery") || combined.includes("out_for_delivery")) {
    return { orderStatus: "out_for_delivery", deliveryStatus: "out_for_delivery" };
  }
  if (primary.includes("manifest") || primary.includes("pickup scheduled")) {
    return { orderStatus: "packed", deliveryStatus: "packed" };
  }
  if (
    primary.includes("in transit") ||
    primary.includes("dispatched") ||
    primary.includes("shipped") ||
    (primary.includes("pending") && !combined.includes("manifest"))
  ) {
    return { orderStatus: "shipped", deliveryStatus: "shipped" };
  }
  return { orderStatus: "packed", deliveryStatus: "packed" };
}

export async function checkDelhiveryPincodeServiceability(
  cfg: DelhiveryConfig,
  pincode: string,
): Promise<DelhiveryServiceabilityResult | null> {
  const cleanPin = extractIndianPincode(pincode);
  if (!cleanPin) return null;
  const activeToken = cfg.mode === "test" && cfg.stagingToken ? cfg.stagingToken : cfg.token;
  if (!activeToken) return null;

  const baseUrl = cfg.mode === "test" && cfg.stagingToken ? DELHIVERY_STAGING_BASE : DELHIVERY_PROD_BASE;
  const fetchFn = cfg.fetchFn ?? fetch;
  try {
    const res = await fetchFn(
      `${baseUrl}/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(cleanPin)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Token ${activeToken}`,
          Accept: "application/json",
        },
      },
    );
    if (!res.ok) return null;
    const data: {
      delivery_codes?: Array<{
        postal_code?: {
          pin?: number | string;
          city?: string;
          state_code?: string;
          cod?: string;
          pre_paid?: string;
          remarks?: string;
        };
      }>;
    } = await res.json();
    const pc = data.delivery_codes?.[0]?.postal_code;
    if (!pc) {
      return { serviceable: false, pincode: cleanPin, remark: "Not serviceable" };
    }
    return {
      serviceable: (pc.remarks ?? "").toLowerCase() !== "embargo",
      pincode: String(pc.pin ?? cleanPin),
      city: pc.city || undefined,
      stateCode: pc.state_code || undefined,
      codAllowed: pc.cod === "Y",
      prepaidAllowed: pc.pre_paid === "Y",
      remark: pc.remarks || undefined,
    };
  } catch {
    return null;
  }
}

export async function createDelhiveryShipment(
  cfg: DelhiveryConfig,
  params: {
    orderId: string;
    orderNumber: string;
    customerName: string;
    customerPhone: string;
    deliveryAddress: string;
    city?: string | null;
    state?: string | null;
    pincode?: string | null;
    storeName: string;
    storeAddress?: string | null;
    invoiceNumber?: string | null;
    productsDesc: string;
    totalQty: number;
    totalCents: number;
    isPaid: boolean;
    forceNew?: boolean;
  },
): Promise<DelhiveryCreateShipmentResult> {
  const pincode = extractIndianPincode(params.pincode || params.deliveryAddress) ?? "641012";
  const pickupLocation = cfg.pickupLocation || params.storeName || "PLS Super Bazar";
  const serviceability = await checkDelhiveryPincodeServiceability(cfg, pincode);

  // Determine whether to hit live Delhivery CMU API vs safe Test Mode simulation.
  // In "test" mode we ONLY hit remote CMU if a dedicated DELHIVERY_STAGING_API_TOKEN is supplied;
  // a production track.delhivery.com token must NEVER auto-manifest a real pickup in test mode.
  const canCallRemoteCmu = cfg.mode === "live" ? Boolean(cfg.token) : Boolean(cfg.stagingToken);

  if (canCallRemoteCmu) {
    const baseUrl = cfg.mode === "live" ? DELHIVERY_PROD_BASE : DELHIVERY_STAGING_BASE;
    const authToken = (cfg.mode === "live" ? cfg.token : cfg.stagingToken)!;
    const fetchFn = cfg.fetchFn ?? fetch;

    const cmuData = {
      shipments: [
        {
          name: params.customerName.slice(0, 80),
          add: params.deliveryAddress.slice(0, 220),
          pin: pincode,
          city: params.city || "",
          state: params.state || "",
          country: "India",
          phone: params.customerPhone.replace(/\D/g, "").slice(-10) || params.customerPhone,
          order: params.orderNumber,
          payment_mode: params.isPaid ? "Pre-paid" : "COD",
          products_desc: params.productsDesc.slice(0, 200) || "Retail Order",
          quantity: String(Math.max(1, params.totalQty)),
          total_amount: String(Math.max(1, Math.round(params.totalCents / 100))),
          cod_amount: params.isPaid ? "0" : String(Math.max(1, Math.round(params.totalCents / 100))),
          weight: "500",
          shipment_width: "15",
          shipment_height: "15",
          shipment_length: "20",
          seller_name: params.storeName.slice(0, 80),
          seller_add: (params.storeAddress || "").slice(0, 200),
          seller_inv: params.invoiceNumber || params.orderNumber,
          pickup_location: pickupLocation,
        },
      ],
      pickup_location: {
        name: pickupLocation,
      },
    };

    const form = new URLSearchParams();
    form.set("format", "json");
    form.set("data", JSON.stringify(cmuData));

    const res = await fetchFn(`${baseUrl}/api/cmu/create.json`, {
      method: "POST",
      headers: {
        Authorization: `Token ${authToken}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
    });

    const text = await res.text();
    let parsed: {
      success?: boolean;
      rmk?: string;
      packages?: Array<{ waybill?: string; status?: string; remarks?: string[] }>;
    } = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Delhivery CMU API returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
    }

    const pkg = parsed.packages?.[0];
    if (!res.ok || !parsed.success || !pkg?.waybill) {
      const reason = pkg?.remarks?.join("; ") || parsed.rmk || text.slice(0, 200);
      throw new Error(`Delhivery manifest failed (${res.status}): ${reason}`);
    }

    return {
      waybill: pkg.waybill,
      trackingUrl: buildDelhiveryTrackingUrl(pkg.waybill),
      courierName: cfg.mode === "live" ? "Delhivery" : "Delhivery (Staging)",
      mode: cfg.mode,
      simulated: false,
      statusText: pkg.status || "Manifested",
      serviceability,
    };
  }

  if (cfg.mode === "live") {
    throw new Error("DELHIVERY_API_TOKEN is required when Delhivery mode is set to Live.");
  }

  const testWaybill = generateTestWaybill(params.orderId, Boolean(params.forceNew));
  return {
    waybill: testWaybill,
    trackingUrl: buildDelhiveryTrackingUrl(testWaybill),
    courierName: "Delhivery (Test)",
    mode: "test",
    simulated: true,
    statusText: "Manifested",
    serviceability,
  };
}

const TEST_STAGE_ORDER: Array<{
  deliveryStatus: DeliveryStatus;
  orderStatus: OrderStatus;
  statusText: string;
  scan: string;
  location: string;
}> = [
  {
    deliveryStatus: "packed",
    orderStatus: "packed",
    statusText: "Manifested",
    scan: "Order Manifested at Pickup Hub [Delhivery Test Mode]",
    location: "Coimbatore Hub, TN",
  },
  {
    deliveryStatus: "shipped",
    orderStatus: "shipped",
    statusText: "In Transit",
    scan: "Shipment In Transit [Delhivery Test Mode]",
    location: "Coimbatore Linehaul Center, TN",
  },
  {
    deliveryStatus: "out_for_delivery",
    orderStatus: "out_for_delivery",
    statusText: "Out For Delivery",
    scan: "Out For Delivery with Field Executive [Delhivery Test Mode]",
    location: "Coimbatore Delivery Centre, TN",
  },
  {
    deliveryStatus: "delivered",
    orderStatus: "delivered",
    statusText: "Delivered",
    scan: "Delivered to Consignee [Delhivery Test Mode]",
    location: "Customer Address",
  },
];

export async function fetchDelhiveryTracking(
  cfg: DelhiveryConfig,
  params: {
    waybill: string;
    currentDeliveryStatus?: DeliveryStatus;
    advanceTestStage?: boolean;
  },
): Promise<DelhiveryTrackingResult> {
  const waybill = params.waybill.trim();
  const trackingUrl = buildDelhiveryTrackingUrl(waybill);

  if (isSimulatedTestWaybill(waybill)) {
    const currentIdx = Math.max(
      0,
      TEST_STAGE_ORDER.findIndex((s) => s.deliveryStatus === params.currentDeliveryStatus),
    );
    const nextIdx = params.advanceTestStage
      ? Math.min(TEST_STAGE_ORDER.length - 1, currentIdx + 1)
      : currentIdx;
    const stage = TEST_STAGE_ORDER[nextIdx];
    const nowIso = new Date().toISOString();
    return {
      waybill,
      trackingUrl,
      statusText: stage.statusText,
      subStatus: stage.deliveryStatus,
      location: stage.location,
      updatedAt: nowIso,
      mappedOrderStatus: stage.orderStatus,
      mappedDeliveryStatus: stage.deliveryStatus,
      simulated: true,
      scans: TEST_STAGE_ORDER.slice(0, nextIdx + 1)
        .reverse()
        .map((s) => ({ scan: s.scan, location: s.location, time: nowIso })),
    };
  }

  const useStaging = cfg.mode === "test" && Boolean(cfg.stagingToken);
  const authToken = useStaging ? cfg.stagingToken : cfg.token;
  if (!authToken) {
    throw new Error("DELHIVERY_API_TOKEN is required to sync live Delhivery tracking.");
  }

  const baseUrl = useStaging ? DELHIVERY_STAGING_BASE : DELHIVERY_PROD_BASE;
  const fetchFn = cfg.fetchFn ?? fetch;
  const res = await fetchFn(
    `${baseUrl}/api/v1/packages/json/?waybill=${encodeURIComponent(waybill)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Token ${authToken}`,
        Accept: "application/json",
      },
    },
  );
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Delhivery tracking lookup failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = JSON.parse(text) as {
    Success?: boolean;
    Error?: string;
    ShipmentData?: Array<{
      Shipment?: {
        AWB?: string;
        Status?: {
          Status?: string;
          SubStatus?: string;
          Instructions?: string;
          StatusLocation?: string;
          StatusDateTime?: string;
        };
        Scans?: Array<{
          ScanDetail?: {
            Scan?: string;
            ScannedLocation?: string;
            ScanDateTime?: string;
          };
        }>;
      };
    }>;
  };

  if (data.Success === false && data.Error) {
    throw new Error(`Delhivery tracking error: ${data.Error}`);
  }

  const shipment = data.ShipmentData?.[0]?.Shipment;
  if (!shipment) {
    throw new Error(`No tracking data returned by Delhivery for waybill ${waybill}.`);
  }

  const statusText = shipment.Status?.Status ?? "Manifested";
  const subStatus = shipment.Status?.SubStatus ?? undefined;
  const mapped = mapDelhiveryStatus(statusText, subStatus);
  const scans: DelhiveryScanEntry[] = (shipment.Scans ?? [])
    .map((entry) => entry.ScanDetail)
    .filter((d): d is NonNullable<typeof d> => Boolean(d))
    .map((d) => ({
      scan: d.Scan ?? "",
      location: d.ScannedLocation ?? "",
      time: d.ScanDateTime ?? "",
    }));

  return {
    waybill: shipment.AWB || waybill,
    trackingUrl,
    statusText,
    subStatus,
    instructions: shipment.Status?.Instructions || undefined,
    location: shipment.Status?.StatusLocation || scans[0]?.location || undefined,
    updatedAt: shipment.Status?.StatusDateTime || scans[0]?.time || undefined,
    mappedOrderStatus: mapped.orderStatus,
    mappedDeliveryStatus: mapped.deliveryStatus,
    simulated: false,
    scans,
  };
}
