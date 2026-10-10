#!/usr/bin/env python3
"""Submit a purchase from a fixture catalog and wait for passkey approval."""

import argparse
import getpass
import json
import os
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# Keep the local demo token out of proxies and redirect destinations.
opener = build_opener(ProxyHandler({}), NoRedirect())


def request(base, token, path, method="GET", payload=None):
    headers = {"Authorization": f"Bearer {token}"}
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = Request(f"{base}/api/agent{path}", data=data, headers=headers, method=method)
    with opener.open(req, timeout=10) as response:
        return json.load(response)


def display_amount(item):
    amount = item["amountMinor"]
    return f'{item["currency"]} {amount // 100}.{amount % 100:02d}'


def checkout(base, token, sku, wait):
    catalog = request(base, token, "/catalog")
    if sku not in {item["sku"] for item in catalog}:
        print(f"Unknown SKU. Choose from {', '.join(item['sku'] for item in catalog)}.")
        return 2

    purchase = request(base, token, "/purchases", "POST", {"sku": sku})
    path = f'/purchases/{purchase["id"]}'
    print(f'{purchase["item"]} · {purchase["merchant"]} · {display_amount(purchase)}', flush=True)
    print(f'Review request {purchase["id"]} at {base}', flush=True)

    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        current = request(base, token, path)
        status = current["status"]
        if status in {"denied", "expired"}:
            print(f"Purchase {status}.")
            return 1
        if status in {"approved", "paid"}:
            try:
                receipt = request(base, token, path + "/pay", "POST")
            except HTTPError as error:
                if error.code != 409 or request(base, token, path)["status"] != "expired":
                    raise
                print("Purchase expired before capture.")
                return 1
            print(f'Mock payment {receipt["id"]} · {display_amount(receipt)}')
            return 0
        time.sleep(min(1, max(0, deadline - time.monotonic())))
    print("Stopped waiting for approval. The request remains available until it expires.")
    return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sku", default="desk-lamp", help="fixture SKU to buy")
    parser.add_argument("--url", default="http://localhost:3000", help="AgentOK localhost URL")
    parser.add_argument("--wait", type=int, default=600, help="seconds to wait for the reviewer")
    args = parser.parse_args()
    try:
        origin = urlsplit(args.url)
        valid_origin = (
            origin.scheme == "http" and origin.hostname == "localhost"
            and origin.netloc == f"localhost:{origin.port}"
            and origin.path in {"", "/"} and not origin.query and not origin.fragment
        )
    except ValueError:
        valid_origin = False
    if not valid_origin or args.wait < 1:
        parser.error("use http://localhost:PORT and a positive wait time")

    token = os.environ.get("AGENTOK_AGENT_TOKEN") or getpass.getpass("Agent token: ").strip()
    try:
        return checkout(args.url.rstrip("/"), token, args.sku, args.wait)
    except HTTPError as error:
        print(f"AgentOK returned HTTP {error.code}: {error.read().decode(errors='replace')}", file=sys.stderr)
    except (URLError, TimeoutError) as error:
        print(f"AgentOK request failed: {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
