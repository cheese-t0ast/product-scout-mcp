# product-scout-mcp

An MCP server that lets Claude search AliExpress using the official Affiliate API.

## Tools

| Tool | What it does |
| --- | --- |
| `search_products` | Keyword search with price range, sort (price / orders), delivery-days filter, currency and ship-to country |
| `get_product_details` | Full details for up to 50 product IDs |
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

## Not yet checked against the live API

- The request signing (HMAC-SHA256, IOP style) and response parsing follow the API's documented
  format but have not been run with real credentials.
- The unit for `min_price` / `max_price` is unconfirmed. If price filters return odd results,
  AliExpress may expect cents. Adjust in `server.py`.
