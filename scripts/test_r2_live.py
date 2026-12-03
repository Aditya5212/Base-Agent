"""Interactive script testing live Cloudflare R2 connectivity, uploads, downloads, presigned URLs, and deletion.

Usage:
  uv run python -m scripts.test_r2_live
"""

from __future__ import annotations

import asyncio
import sys
import uuid

import httpx

from app.core.config import settings
from app.services.r2_storage import r2_storage_service

# ---- Constants -----------------------------------------------------------

# Minimal valid 1x1 PNG binary payload (no external fixture dependency)
SAMPLE_PNG_BYTES = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15c4\x00\x00\x00\nIDATx\x9cc\x00\x01\x00"
    b"\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)


# ---- Helpers -------------------------------------------------------------


def _print_safe_config_summary() -> None:
    """Prints non-secret configuration diagnostics for R2 troubleshooting."""
    endpoint = settings.r2_effective_endpoint_url or "(none)"
    host = endpoint.split("://")[-1].split("/")[0] if endpoint != "(none)" else "(none)"
    print(f"R2 configured     : {r2_storage_service.is_configured}")
    print(f"Bucket name       : {settings.r2_effective_bucket_name or '(none)'}")
    print(f"Endpoint host     : {host}")
    print(f"Region            : {settings.R2_REGION}")
    print(
        f"Access key length : {len(settings.r2_effective_access_key or '')} chars "
        f"| Secret length: {len(settings.r2_effective_secret_key or '')} chars"
    )


# ---- Main Execution ------------------------------------------------------


async def main() -> int:
    """Runs an end-to-end Cloudflare R2 bucket smoke test."""
    print("=== Cloudflare R2 Bucket Live Smoke Test ===")
    _print_safe_config_summary()

    if not r2_storage_service.is_configured:
        print("\n[FAIL] R2 credentials are incomplete. In-memory fallback would be used.")
        return 1

    probe_key = f"diag/r2-probe-{uuid.uuid4().hex[:8]}.png"
    uploaded = False

    try:
        # 1. List existing objects (verifies read/list permissions & bucket access)
        print("\n[1/6] Listing bucket objects (max_keys=5)...")
        listed = await r2_storage_service.list_objects(max_keys=5)
        print(f"  OK -> total returned={listed.get('total_count', 0)}")

        # 2. Upload probe PNG
        print(f"[2/6] Uploading test image ({len(SAMPLE_PNG_BYTES)} bytes) to '{probe_key}'...")
        await r2_storage_service.upload_file(
            file_data=SAMPLE_PNG_BYTES,
            file_key=probe_key,
            content_type="image/png",
        )
        uploaded = True
        print("  OK -> upload_file succeeded.")

        # 3. Verify HEAD existence
        print("[3/6] Checking file_exists...")
        exists = await r2_storage_service.file_exists(probe_key)
        if not exists:
            raise RuntimeError("file_exists returned False immediately after upload.")
        print("  OK -> object exists in bucket.")

        # 4. Direct S3 download verification
        print("[4/6] Downloading object via S3 GetObject...")
        downloaded = await r2_storage_service.download_file(probe_key)
        if downloaded != SAMPLE_PNG_BYTES:
            raise RuntimeError(
                f"Downloaded payload mismatch ({len(downloaded)} vs {len(SAMPLE_PNG_BYTES)} bytes)."
            )
        print(f"  OK -> downloaded exact {len(downloaded)} bytes.")

        # 5. Presigned URL generation + HTTP GET test
        print("[5/6] Generating SigV4 presigned URL and fetching via HTTP...")
        presigned_url = await r2_storage_service.generate_presigned_url(probe_key, expires_in=300)
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(presigned_url)
            resp.raise_for_status()
            if resp.content != SAMPLE_PNG_BYTES:
                raise RuntimeError("Presigned URL GET returned unexpected bytes.")
        print(f"  OK -> presigned GET returned HTTP {resp.status_code} ({len(resp.content)} bytes).")

        print("\n[PASS] All Cloudflare R2 bucket checks succeeded.")
        return 0
    except Exception as exc:
        print(f"\n[FAIL] {type(exc).__name__}: {exc}")
        if "Unauthorized" in str(exc) or "InvalidAccessKeyId" in str(exc) or "SignatureDoesNotMatch" in str(exc):
            print(
                "\nTroubleshooting:\n"
                "  1. In Cloudflare Dashboard -> R2 -> Manage R2 API Tokens, create/check a token with 'Object Read & Write'.\n"
                "  2. Copy the Token's 'Access Key ID' (32 chars) -> R2_ACCESS_KEY_ID and 'Secret Access Key' (64 chars) -> R2_SECRET_ACCESS_KEY in .env.\n"
                "     (Note: CLOUDFLARE_API_TOKEN alone is NOT S3 Access/Secret keys, and an Account/User API token cannot sign S3 PutObject requests.)\n"
                "  3. Ensure the token covers the 'base-agent' bucket (or 'Apply to all buckets in this account').\n"
                "  4. Restart `uv run main.py` after updating .env so the FastAPI process picks up the new keys."
            )
        return 1
    finally:
        if uploaded:
            print(f"[6/6] Cleaning up test object '{probe_key}'...")
            try:
                await r2_storage_service.delete_file(probe_key)
                print("  OK -> deleted test object.")
            except Exception as cleanup_exc:
                print(f"  WARN -> failed to delete '{probe_key}': {cleanup_exc}")


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
