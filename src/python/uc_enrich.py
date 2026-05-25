import argparse
import html as html_module
import json
import pathlib
import re
import subprocess
import sys
import time

import undetected_chromedriver as uc
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait


def detect_chrome_major(binary_path: str) -> int | None:
    try:
        output = subprocess.check_output([binary_path, "--version"], text=True).strip()
    except Exception:
        return None

    parts = output.split()
    for part in parts:
        if part and part[0].isdigit():
            return int(part.split(".", 1)[0])
    return None


def ensure_dir(path_str: str) -> pathlib.Path:
    path = pathlib.Path(path_str)
    path.mkdir(parents=True, exist_ok=True)
    return path


def write_debug(debug_dir: pathlib.Path, stem: str, body_text: str, html_text: str) -> None:
    (debug_dir / f"{stem}.txt").write_text(body_text, encoding="utf-8")
    (debug_dir / f"{stem}.html").write_text(html_text, encoding="utf-8")


def looks_blocked(text: str) -> bool:
    lowered = text.lower()
    return "access denied" in lowered or "you don't have permission to access" in lowered


def extract_property_website(html: str) -> str:
    patterns = [
        r'href="([^"]+)"[^>]*class="[^"]*propertyWebsite[^"]*"',
        r'class="[^"]*propertyWebsite[^"]*"[^>]*href="([^"]+)"',
    ]
    for pattern in patterns:
        match = re.search(pattern, html)
        if match:
            return html_module.unescape(match.group(1))
    return ""


def build_driver(args: argparse.Namespace):
    options = uc.ChromeOptions()
    options.binary_location = args.chrome_binary
    options.add_argument(f"--user-data-dir={args.user_data_dir}")
    options.add_argument(f"--profile-directory={args.profile_directory}")
    options.add_argument("--lang=en-US,en")
    options.add_argument("--window-size=1440,1100")
    options.add_argument("--disable-blink-features=AutomationControlled")

    version_main = detect_chrome_major(args.chrome_binary)

    return uc.Chrome(
      options=options,
      version_main=version_main,
      headless=args.headless,
      use_subprocess=True,
    )


def read_body_text(driver) -> str:
    return driver.find_element(By.TAG_NAME, "body").text


def wait_for_page_ready(driver, timeout_ms: int) -> str:
    timeout_seconds = max(timeout_ms / 1000, 5)
    WebDriverWait(driver, timeout_seconds).until(
        lambda current_driver: len(read_body_text(current_driver).strip()) > 100
    )
    return read_body_text(driver)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--chrome-binary", required=True)
    parser.add_argument("--user-data-dir", required=True)
    parser.add_argument("--profile-directory", default="Default")
    parser.add_argument("--timeout-ms", type=int, default=60000)
    parser.add_argument("--debug-dir", required=True)
    parser.add_argument("--detail-delay-ms", type=int, default=3000)
    parser.add_argument("--max-details", type=int, default=20)
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--manual-recovery", action="store_true")
    args = parser.parse_args()

    debug_dir = ensure_dir(args.debug_dir)
    output_path = pathlib.Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    items = json.loads(pathlib.Path(args.input).read_text(encoding="utf-8"))
    items = items[: max(args.max_details, 0)]

    driver = build_driver(args)
    results = []

    try:
        for index, item in enumerate(items, start=1):
            url = item.get("url")
            listing_id = item.get("id") or f"detail-{index}"
            if not url:
                continue

            try:
                driver.get(url)
                time.sleep(max(args.detail_delay_ms / 1000, 1.5))
                body_text = wait_for_page_ready(driver, args.timeout_ms)

                if looks_blocked(body_text) and args.manual_recovery:
                    stem = f"uc-detail-{index:02d}"
                    write_debug(debug_dir, stem, body_text, driver.page_source)
                    print("", file=sys.stderr)
                    print(f"Apartments.com blocked detail page {index}.", file=sys.stderr)
                    print("Use the opened Chrome window to navigate until the property details are visible.", file=sys.stderr)
                    input("Press Enter here once the detail page is visible in Chrome... ")
                    time.sleep(1.5)
                    body_text = wait_for_page_ready(driver, args.timeout_ms)

                if looks_blocked(body_text):
                    stem = f"uc-detail-{index:02d}"
                    write_debug(debug_dir, stem, body_text, driver.page_source)
                    continue

                page_html = driver.page_source
                property_website_url = extract_property_website(page_html)

                results.append(
                    {
                        "id": listing_id,
                        "url": driver.current_url,
                        "bodyText": body_text,
                        "pageHtml": page_html,
                        "propertyWebsiteUrl": property_website_url,
                    }
                )
            except Exception as exc:
                print(f"Error processing {url}: {exc}", file=sys.stderr)
                try:
                    driver.quit()
                except Exception:
                    pass
                print("Restarting browser session...", file=sys.stderr)
                driver = build_driver(args)
                continue
    finally:
        try:
            driver.quit()
        except Exception:
            pass

    output_path.write_text(json.dumps(results), encoding="utf-8")


if __name__ == "__main__":
    main()
