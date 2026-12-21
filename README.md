# product-scout-mcp

An MCP server that lets Claude search AliExpress using the official Affiliate API.

## Tools

| Tool | What it does |
| --- | --- |
| `search_products` | Keyword search with price range, sort (price / orders), delivery-days filter, currency and ship-to country |
| `get_product_details` | Full details for up to 50 product IDs |
| `get_product_variants` | Every variant (SKU) of one product with its own price, shipping fee, delivery days and link (needs the SKU Dimension API permission) |
| `hot_products` | Trending / high-commission products, optionally filtered by keyword |

Each result has: title, price, original price, discount, rating %, recent sales, shop, category, link and image.

## Setup

1. Sign up at https://portals.aliexpress.com, then create an app under the Open Platform
   (https://openservice.aliexpress.com) to get an **App Key** and **App Secret**.
   A **Tracking ID** from the affiliate portal is optional (it makes links affiliate links).
2. Clone this repo and register the server with Claude Code (requires [uv](https://docs.astral.sh/uv/)):

   ```sh
   claude mcp add aliexpress --scope user -e ALIEXPRESS_APP_KEY=your_key -e ALIEXPRESS_APP_SECRET=your_secret -- uv --directory /path/to/aliexpress-mcp run aliexpress-mcp
   ```

   Never commit your App Key or Secret; pass them as environment variables as shown.

## Optional settings (env vars)

| Variable | Default |
| --- | --- |
| `ALIEXPRESS_TRACKING_ID` | none |
| `ALIEXPRESS_CURRENCY` | `AUD` |
| `ALIEXPRESS_SHIP_TO` | `AU` |
| `ALIEXPRESS_LANGUAGE` | `EN` |

## Notes from testing against the live API

- `min_price` / `max_price` are in normal currency units; the server converts them to cents,
  which is what the API expects.
- The API only returns products that can be promoted through the affiliate program, so not every
  AliExpress listing appears.
- `price_asc` / `orders_desc` sorting is only approximate on AliExpress's side.
- `hot_products` needs the Advanced API permission group. AliExpress mostly ignores its keyword, so
  with keywords the tool scans up to 250 trending items and keeps titles containing every keyword word.
