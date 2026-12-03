"""MCP server exposing AliExpress product search tools."""

from __future__ import annotations

import os
from typing import Literal

from mcp.server.mcpserver import MCPServer

from .client import AliExpressClient, AliExpressError, extract_products

mcp = MCPServer("aliexpress")

_client: AliExpressClient | None = None

SortOrder = Literal[
    "relevance", "price_asc", "price_desc", "orders_asc", "orders_desc"
]
_SORT_MAP = {
    "price_asc": "SALE_PRICE_ASC",
    "price_desc": "SALE_PRICE_DESC",
    "orders_asc": "LAST_VOLUME_ASC",
    "orders_desc": "LAST_VOLUME_DESC",
}


def client() -> AliExpressClient:
    global _client
    if _client is None:
        _client = AliExpressClient()
    return _client


def _cents(amount: float | None) -> int | None:
    return None if amount is None else int(round(amount * 100))


def _error(e: AliExpressError) -> dict:
    msg = str(e)
    if "405" in msg and "empty" in msg.lower():
        return {"total": 0, "products": []}
    if "InsufficientPermission" in msg:
        return {"error": "This AliExpress app doesn't have permission for this API yet "
                         "(apps in Test status can't use it). " + msg}
    return {"error": msg}


def _defaults() -> dict[str, str]:
    return {
        "target_currency": os.environ.get("ALIEXPRESS_CURRENCY", "AUD"),
        "target_language": os.environ.get("ALIEXPRESS_LANGUAGE", "EN"),
        "ship_to_country": os.environ.get("ALIEXPRESS_SHIP_TO", "AU"),
    }


@mcp.tool()
def search_products(
    keywords: str,
    min_price: float | None = None,
    max_price: float | None = None,
    sort: SortOrder = "relevance",
    page: int = 1,
    page_size: int = 20,
    max_delivery_days: int | None = None,
    currency: str | None = None,
    ship_to: str | None = None,
) -> dict:
    """Search AliExpress products by keyword.

    Args:
        keywords: What to search for, e.g. "PETG filament 1.75mm".
        min_price / max_price: Price range in the target currency.
        sort: relevance, price_asc, price_desc, orders_asc or orders_desc.
        page: 1-based page number.
        page_size: Results per page (1-50).
        max_delivery_days: Only items that deliver within this many days (3, 5, 7 or 10).
        currency: Price currency (default from ALIEXPRESS_CURRENCY, else AUD).
        ship_to: Two-letter country code to ship to (default from ALIEXPRESS_SHIP_TO, else AU).
    """
    params = _defaults()
    if currency:
        params["target_currency"] = currency.upper()
    if ship_to:
        params["ship_to_country"] = ship_to.upper()
    try:
        result = client().call(
            "aliexpress.affiliate.product.query",
            keywords=keywords,
            # The API takes prices in cents of the target currency.
            min_sale_price=_cents(min_price),
            max_sale_price=_cents(max_price),
            sort=_SORT_MAP.get(sort),
            page_no=page,
            page_size=max(1, min(page_size, 50)),
            delivery_days=max_delivery_days,
            **params,
        )
    except AliExpressError as e:
        return _error(e)
    return {
        "total": result.get("total_record_count"),
        "page": page,
        "products": extract_products(result),
    }


@mcp.tool()
def get_product_details(product_ids: list[str], currency: str | None = None, ship_to: str | None = None) -> dict:
    """Get full details for up to 50 AliExpress product IDs (from search results or product URLs)."""
    params = _defaults()
    if currency:
        params["target_currency"] = currency.upper()
    if ship_to:
        params["country"] = ship_to.upper()
    else:
        params["country"] = params["ship_to_country"]
    params.pop("ship_to_country")
    try:
        result = client().call(
            "aliexpress.affiliate.productdetail.get",
            product_ids=product_ids[:50],
            **params,
        )
    except AliExpressError as e:
        return _error(e)
    return {"products": extract_products(result)}


HOT_SCAN_PAGES = 5  # pages of 50 scanned when filtering trending products by keyword


def _matches(title: str | None, words: list[str]) -> bool:
    t = (title or "").lower()
    return all(w in t for w in words)


@mcp.tool()
def hot_products(keywords: str | None = None, page: int = 1, page_size: int = 20) -> dict:
    """List currently trending AliExpress products.

    AliExpress mostly ignores the keyword for trending products, so when keywords
    are given this scans up to 250 trending items and keeps only those whose title
    contains every keyword word. For a targeted best-seller search, use
    search_products with sort="orders_desc" instead.
    """
    size = max(1, min(page_size, 50))
    words = [w for w in (keywords or "").lower().split() if w]
    if not words:
        try:
            result = client().call(
                "aliexpress.affiliate.hotproduct.query", page_no=page, page_size=size, **_defaults()
            )
        except AliExpressError as e:
            return _error(e)
        return {"total": result.get("total_record_count"), "products": extract_products(result)}

    matched: list[dict] = []
    scanned = 0
    for p in range(1, HOT_SCAN_PAGES + 1):
        try:
            result = client().call(
                "aliexpress.affiliate.hotproduct.query",
                keywords=keywords, page_no=p, page_size=50, **_defaults(),
            )
        except AliExpressError as e:
            if matched or scanned:
                break
            return _error(e)
        batch = extract_products(result)
        scanned += len(batch)
        matched += [x for x in batch if _matches(x["title"], words)]
        if len(batch) < 50:
            break
    start = (max(1, page) - 1) * size
    return {
        "matched": len(matched),
        "scanned": scanned,
        "products": matched[start:start + size],
        "note": "Trending items filtered by title keywords. Few or no matches? "
                "Try search_products with sort='orders_desc'.",
    }


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
