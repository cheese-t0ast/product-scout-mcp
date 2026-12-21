// Product Scout: a remote MCP server (Streamable HTTP, stateless) for the
// AliExpress Affiliate API, running on Cloudflare Workers.
//
// Endpoint: POST /mcp/<ACCESS_TOKEN>. The secret path segment is the only
// auth, so keep the full URL private.

interface Env {
  ALIEXPRESS_APP_KEY: string;
  ALIEXPRESS_APP_SECRET: string;
  ACCESS_TOKEN: string;
  ALIEXPRESS_TRACKING_ID?: string;
  CURRENCY?: string;
  SHIP_TO?: string;
  LANGUAGE?: string;
}

const GATEWAY = "https://api-sg.aliexpress.com/sync";
const SERVER_INFO = { name: "product-scout", version: "0.4.0" };
const HOT_SCAN_PAGES = 5; // pages of 50 scanned when filtering trending products by keyword
const SORT_MAP: Record<string, string> = {
  price_asc: "SALE_PRICE_ASC",
  price_desc: "SALE_PRICE_DESC",
  orders_asc: "LAST_VOLUME_ASC",
  orders_desc: "LAST_VOLUME_DESC",
};

const TOOLS = [
  {
    name: "search_products",
    description:
      "Search AliExpress products by keyword. Returns title, price, original price, discount, rating, recent sales, shop, category, link and image.",
    inputSchema: {
      type: "object",
      properties: {
        keywords: { type: "string", description: 'What to search for, e.g. "PETG filament 1.75mm".' },
        min_price: { type: "number", description: "Minimum price in the target currency (e.g. 15 for $15)." },
        max_price: { type: "number", description: "Maximum price in the target currency." },
        sort: {
          type: "string",
          enum: ["relevance", "price_asc", "price_desc", "orders_asc", "orders_desc"],
          default: "relevance",
        },
        page: { type: "integer", minimum: 1, default: 1 },
        page_size: { type: "integer", minimum: 1, maximum: 50, default: 20 },
        max_delivery_days: { type: "integer", description: "Only items delivering within this many days (3, 5, 7 or 10)." },
        currency: { type: "string", description: "Price currency, default AUD." },
        ship_to: { type: "string", description: "Two-letter ship-to country code, default AU." },
      },
      required: ["keywords"],
    },
  },
  {
    name: "get_product_details",
    description: "Get details for up to 50 AliExpress product IDs (from search results or product URLs).",
    inputSchema: {
      type: "object",
      properties: {
        product_ids: { type: "array", items: { type: "string" }, maxItems: 50 },
        currency: { type: "string" },
        ship_to: { type: "string" },
      },
      required: ["product_ids"],
    },
  },
  {
    name: "get_product_variants",
    description:
      "List every variant (SKU) of one AliExpress product (colour, size, bundle etc.) with its own price incl. tax, shipping fee, delivery time and buy link, cheapest first.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string", description: "Product ID from search results, or an AliExpress product URL." },
        currency: { type: "string", description: "Price currency, default AUD." },
        ship_to: { type: "string", description: "Two-letter ship-to country code, default AU." },
      },
      required: ["product_id"],
    },
  },
  {
    name: "hot_products",
    description:
      "List trending AliExpress products. With keywords, scans up to 250 trending items and keeps those whose title contains every keyword word (AliExpress itself mostly ignores the keyword here). For targeted best-sellers use search_products with sort=orders_desc.",
    inputSchema: {
      type: "object",
      properties: {
        keywords: { type: "string" },
        page: { type: "integer", minimum: 1, default: 1 },
        page_size: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
    },
  },
];

class ApiError extends Error {}

async function sign(params: Record<string, string>, secret: string): Promise<string> {
  const payload = Object.keys(params).sort().map((k) => k + params[k]).join("");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

async function callApi(env: Env, method: string, biz: Record<string, unknown>): Promise<any> {
  const params: Record<string, string> = {
    app_key: env.ALIEXPRESS_APP_KEY,
    method,
    sign_method: "sha256",
    timestamp: String(Date.now()),
    format: "json",
    v: "2.0",
  };
  if (env.ALIEXPRESS_TRACKING_ID) params.tracking_id = env.ALIEXPRESS_TRACKING_ID;
  for (const [k, v] of Object.entries(biz)) {
    if (v === undefined || v === null || v === "") continue;
    params[k] = Array.isArray(v) ? v.join(",") : String(v);
  }
  params.sign = await sign(params, env.ALIEXPRESS_APP_SECRET);

  const resp = await fetch(GATEWAY, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded;charset=utf-8" },
    body: new URLSearchParams(params),
  });
  if (!resp.ok) throw new ApiError(`HTTP ${resp.status} from AliExpress`);
  // SKU IDs exceed JavaScript's safe integer range; quote them before parsing.
  const data: any = JSON.parse((await resp.text()).replace(/"sku_id":\s*(\d+)/g, '"sku_id":"$1"'));
  if (data.error_response) {
    const e = data.error_response;
    throw new ApiError(`${e.code}: ${e.msg}${e.sub_msg ? ` (${e.sub_msg})` : ""}`);
  }
  const body = data[method.replaceAll(".", "_") + "_response"] ?? data;
  const result = body.resp_result ?? body;
  if (result.resp_code !== undefined && String(result.resp_code) !== "200") {
    throw new ApiError(`${result.resp_code}: ${result.resp_msg}`);
  }
  return result.result ?? result;
}

function normalize(p: any) {
  return {
    id: p.product_id,
    title: p.product_title,
    price: p.target_sale_price ?? p.sale_price,
    original_price: p.target_original_price ?? p.original_price,
    currency: p.target_sale_price_currency ?? p.sale_price_currency,
    discount: p.discount,
    rating_pct: p.evaluate_rate ?? null,
    sold_recently: p.lastest_volume,
    shop: p.shop_name,
    category: p.second_level_category_name ?? p.first_level_category_name,
    url: p.promotion_link ?? p.product_detail_url,
    image: p.product_main_image_url,
  };
}

function products(result: any) {
  let list = result?.products?.product ?? [];
  if (!Array.isArray(list)) list = [list];
  return list.map(normalize);
}

function friendlyError(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.startsWith("405") && msg.toLowerCase().includes("empty")) return { total: 0, products: [] };
  if (msg.includes("InsufficientPermission")) {
    return { error: "This AliExpress app doesn't have permission for this API yet (apps in Test status can't use it). " + msg };
  }
  return { error: msg };
}

const cents = (n: unknown) => (typeof n === "number" ? Math.round(n * 100) : undefined);
const clampSize = (n: unknown) => Math.max(1, Math.min(Number(n ?? 20) || 20, 50));

async function runTool(env: Env, name: string, a: any): Promise<unknown> {
  const currency = (a.currency ?? env.CURRENCY ?? "AUD").toUpperCase();
  const shipTo = (a.ship_to ?? env.SHIP_TO ?? "AU").toUpperCase();
  const language = env.LANGUAGE ?? "EN";
  try {
    if (name === "search_products") {
      const page = Number(a.page ?? 1);
      const r = await callApi(env, "aliexpress.affiliate.product.query", {
        keywords: a.keywords,
        min_sale_price: cents(a.min_price), // API expects cents
        max_sale_price: cents(a.max_price),
        sort: SORT_MAP[a.sort ?? ""],
        page_no: page,
        page_size: clampSize(a.page_size),
        delivery_days: a.max_delivery_days,
        target_currency: currency,
        target_language: language,
        ship_to_country: shipTo,
      });
      return { total: r.total_record_count, page, products: products(r) };
    }
    if (name === "get_product_details") {
      const r = await callApi(env, "aliexpress.affiliate.productdetail.get", {
        product_ids: (a.product_ids ?? []).slice(0, 50),
        target_currency: currency,
        target_language: language,
        country: shipTo,
      });
      return { products: products(r) };
    }
    if (name === "get_product_variants") {
      const id = String(a.product_id ?? "").match(/\d{10,}/)?.[0] ?? String(a.product_id ?? "").trim();
      let r = await callApi(env, "aliexpress.affiliate.product.sku.detail.get", {
        product_id: id, need_deliver_info: "Yes",
        target_currency: currency, target_language: language, ship_to_country: shipTo,
      });
      while (r && typeof r === "object" && !r.ae_item_info && r.result && typeof r.result === "object") r = r.result;
      const info = r?.ae_item_info ?? {};
      let skus = r?.ae_item_sku_info?.traffic_sku_info_list ?? [];
      if (!Array.isArray(skus)) skus = [skus];
      const variants = skus.map((s: any) => {
        let options: Record<string, string> = {};
        try {
          for (const d of JSON.parse(s.sku_properties ?? "[]")) Object.assign(options, d);
        } catch { /* keep empty */ }
        if (Object.keys(options).length === 0 && s.color) options = { color: s.color };
        return {
          sku_id: String(s.sku_id),
          options,
          price: s.sale_price_with_tax,
          original_price: s.price_with_tax,
          discount_pct: s.discount_rate,
          currency: s.currency,
          shipping_fee: s.shipping_fees,
          delivery_days: s.min_delivery_days ? `${s.min_delivery_days}-${s.max_delivery_days}` : s.delivery_days,
          ships_from: s.ship_from_country,
          image: s.sku_image_link,
          url: s.link,
        };
      });
      const num = (v: any) => (Number.isFinite(Number(v.price)) ? Number(v.price) : Infinity);
      variants.sort((x: any, y: any) => num(x) - num(y));
      return {
        product: {
          id: info.product_id,
          title: info.en_title ?? info.title,
          store: info.store_name,
          brand: info.brand,
          condition: info.condition,
          rating: info.product_score,
          reviews: info.review_number,
          category: info.display_category_name_l3 ?? info.display_category_name_l2,
          image: info.image_link,
        },
        variant_count: variants.length,
        variants,
      };
    }
    if (name === "hot_products") {
      const base = { target_currency: currency, target_language: language, ship_to_country: shipTo };
      const size = clampSize(a.page_size);
      const page = Math.max(1, Number(a.page ?? 1));
      const words = String(a.keywords ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        const r = await callApi(env, "aliexpress.affiliate.hotproduct.query", { ...base, page_no: page, page_size: size });
        return { total: r.total_record_count, products: products(r) };
      }
      // AliExpress mostly ignores the keyword for trending items, so scan up to
      // 250 and keep those whose title contains every keyword word.
      const matched: any[] = [];
      let scanned = 0;
      for (let p = 1; p <= HOT_SCAN_PAGES; p++) {
        let batch: any[];
        try {
          batch = products(await callApi(env, "aliexpress.affiliate.hotproduct.query", {
            ...base, keywords: a.keywords, page_no: p, page_size: 50,
          }));
        } catch (e) {
          if (scanned) break;
          throw e;
        }
        scanned += batch.length;
        matched.push(...batch.filter((x) => words.every((w) => String(x.title ?? "").toLowerCase().includes(w))));
        if (batch.length < 50) break;
      }
      return {
        matched: matched.length,
        scanned,
        products: matched.slice((page - 1) * size, page * size),
        note: "Trending items filtered by title keywords. Few or no matches? Try search_products with sort='orders_desc'.",
      };
    }
    return { error: `Unknown tool: ${name}` };
  } catch (e) {
    return friendlyError(e);
  }
}

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

async function handleRpc(env: Env, msg: Rpc): Promise<object | null> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined || msg.id === null) return null; // notification

  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: "Search and compare AliExpress products. Prices are in AUD and ship to Australia unless told otherwise.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = msg.params?.name;
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      const out: any = await runTool(env, name, msg.params?.arguments ?? {});
      return reply({ content: [{ type: "text", text: JSON.stringify(out) }], isError: Boolean(out?.error) });
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request: Request, rawEnv: Env): Promise<Response> {
    // Secrets piped in from a shell can carry a trailing newline; trim them.
    const env: Env = {
      ...rawEnv,
      ALIEXPRESS_APP_KEY: (rawEnv.ALIEXPRESS_APP_KEY ?? "").trim(),
      ALIEXPRESS_APP_SECRET: (rawEnv.ALIEXPRESS_APP_SECRET ?? "").trim(),
      ACCESS_TOKEN: (rawEnv.ACCESS_TOKEN ?? "").trim(),
      ALIEXPRESS_TRACKING_ID: rawEnv.ALIEXPRESS_TRACKING_ID?.trim(),
    };
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "mcp" || parts.length !== 2 || !env.ACCESS_TOKEN || !timingSafeEqual(parts[1], env.ACCESS_TOKEN)) {
      return new Response("Not found", { status: 404 });
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }

    const msgs: Rpc[] = Array.isArray(body) ? body : [body];
    const results = (await Promise.all(msgs.map((m) => handleRpc(env, m)))).filter(Boolean);
    if (results.length === 0) return new Response(null, { status: 202 });
    return Response.json(Array.isArray(body) ? results : results[0]);
  },
};
