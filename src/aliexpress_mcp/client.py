"""Minimal client for the AliExpress Open Platform (Affiliate API).

Requests go to the IOP gateway and are signed with HMAC-SHA256: all parameters
(except `sign`) are sorted by key, concatenated as key+value, and hashed with the
app secret as the key. The hex digest is uppercased.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import time
from typing import Any

import httpx

GATEWAY = "https://api-sg.aliexpress.com/sync"


class AliExpressError(RuntimeError):
    pass


def _env(name: str) -> str:
    """Read a setting from the process environment, falling back to the Windows
    user environment (HKCU\\Environment). Apps started before the variable was
    set don't pass it on to child processes."""
    value = os.environ.get(name, "")
    if not value and os.name == "nt":
        try:
            import winreg

            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
                value = str(winreg.QueryValueEx(key, name)[0])
        except OSError:
            value = ""
    return value


def sign(params: dict[str, str], secret: str) -> str:
    payload = "".join(f"{k}{params[k]}" for k in sorted(params))
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest().upper()


class AliExpressClient:
    def __init__(
        self,
        app_key: str | None = None,
        app_secret: str | None = None,
        tracking_id: str | None = None,
    ) -> None:
        self.app_key = app_key or _env("ALIEXPRESS_APP_KEY")
        self.app_secret = app_secret or _env("ALIEXPRESS_APP_SECRET")
        self.tracking_id = tracking_id or _env("ALIEXPRESS_TRACKING_ID")
        if not self.app_key or not self.app_secret:
            raise AliExpressError(
                "Missing credentials: set ALIEXPRESS_APP_KEY and ALIEXPRESS_APP_SECRET "
                "(get them at https://portals.aliexpress.com)."
            )
        self._http = httpx.Client(timeout=20)

    def call(self, method: str, **biz: Any) -> dict[str, Any]:
        params: dict[str, str] = {
            "app_key": self.app_key,
            "method": method,
            "sign_method": "sha256",
            "timestamp": str(int(time.time() * 1000)),
            "format": "json",
            "v": "2.0",
        }
        if self.tracking_id:
            params["tracking_id"] = self.tracking_id
        for k, v in biz.items():
            if v is None or v == "":
                continue
            params[k] = ",".join(map(str, v)) if isinstance(v, (list, tuple)) else str(v)
        params["sign"] = sign(params, self.app_secret)

        resp = self._http.post(GATEWAY, data=params)
        resp.raise_for_status()
        data = resp.json()

        if "error_response" in data:
            err = data["error_response"]
            raise AliExpressError(f"{err.get('code')}: {err.get('msg')} ({err.get('sub_msg', '')})")

        key = method.replace(".", "_") + "_response"
        body = data.get(key, data)
        result = body.get("resp_result", body)
        code = result.get("resp_code")
        if code not in (None, 200, "200"):
            raise AliExpressError(f"API returned {code}: {result.get('resp_msg')}")
        return result.get("result", result)


def normalize_product(p: dict[str, Any]) -> dict[str, Any]:
    """Keep the fields that matter for comparing products."""
    return {
        "id": p.get("product_id"),
        "title": p.get("product_title"),
        "price": p.get("target_sale_price") or p.get("sale_price"),
        "original_price": p.get("target_original_price") or p.get("original_price"),
        "currency": p.get("target_sale_price_currency") or p.get("sale_price_currency"),
        "discount": p.get("discount"),
        "rating_pct": p.get("evaluate_rate"),
        "sold_recently": p.get("lastest_volume"),
        "shop": p.get("shop_name"),
        "category": p.get("second_level_category_name") or p.get("first_level_category_name"),
        "ship_to_days": p.get("ship_to_days"),
        "url": p.get("promotion_link") or p.get("product_detail_url"),
        "image": p.get("product_main_image_url"),
    }


def extract_products(result: dict[str, Any]) -> list[dict[str, Any]]:
    products = (result.get("products") or {}).get("product") or []
    if isinstance(products, dict):
        products = [products]
    return [normalize_product(p) for p in products]
