import argparse
import json
import pathlib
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


def write_debug(debug_dir: pathlib.Path, body_text: str, html_text: str) -> None:
    (debug_dir / "uc-last-body.txt").write_text(body_text, encoding="utf-8")
    (debug_dir / "uc-last.html").write_text(html_text, encoding="utf-8")


def write_page_debug(debug_dir: pathlib.Path, page_number: int, body_text: str, html_text: str) -> None:
    safe_page = str(page_number).zfill(2)
    (debug_dir / f"uc-page-{safe_page}.txt").write_text(body_text, encoding="utf-8")
    (debug_dir / f"uc-page-{safe_page}.html").write_text(html_text, encoding="utf-8")


def looks_blocked(text: str) -> bool:
    lowered = text.lower()
    return "access denied" in lowered or "you don't have permission to access" in lowered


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


def capture_current_page(driver, args: argparse.Namespace, page_number: int) -> str:
    body_text = wait_for_page_ready(driver, args.timeout_ms)

    if looks_blocked(body_text) and args.manual_recovery:
        write_debug(args.debug_dir_path, body_text, driver.page_source)
        print("", file=sys.stderr)
        print(f"Apartments.com blocked page {page_number}.", file=sys.stderr)
        print("Use the opened Chrome window to navigate until listing results are visible.", file=sys.stderr)
        input("Press Enter here once the listings are visible in Chrome... ")
        time.sleep(1.5)
        body_text = wait_for_page_ready(driver, args.timeout_ms)

    if looks_blocked(body_text):
        write_debug(args.debug_dir_path, body_text, driver.page_source)
        raise RuntimeError(
            "Apartments.com blocked this browser session while paginating results. "
            "Try slowing down further or reusing a profile that can already access the site."
        )

    write_page_debug(args.debug_dir_path, page_number, body_text, driver.page_source)
    return body_text


def find_next_button(driver):
    selectors = [
        "a[aria-label='Next']",
        "a[rel='next']",
        "a.next",
        "li.next a",
    ]

    for selector in selectors:
        elements = driver.find_elements(By.CSS_SELECTOR, selector)
        for element in elements:
            if element.is_displayed() and element.is_enabled():
                return element

    xpath_candidates = [
        "//a[normalize-space()='Next']",
        "//button[normalize-space()='Next']",
    ]
    for xpath in xpath_candidates:
        elements = driver.find_elements(By.XPATH, xpath)
        for element in elements:
            if element.is_displayed() and element.is_enabled():
                return element

    return None


def click_next_page(driver, timeout_ms: int) -> bool:
    next_button = find_next_button(driver)
    if not next_button:
        return False

    previous_url = driver.current_url
    previous_text = read_body_text(driver)
    driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", next_button)
    driver.execute_script("arguments[0].click();", next_button)

    timeout_seconds = max(timeout_ms / 1000, 5)
    WebDriverWait(driver, timeout_seconds).until(
        lambda current_driver: current_driver.current_url != previous_url
        or read_body_text(current_driver) != previous_text
    )
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--chrome-binary", required=True)
    parser.add_argument("--user-data-dir", required=True)
    parser.add_argument("--profile-directory", default="Default")
    parser.add_argument("--timeout-ms", type=int, default=60000)
    parser.add_argument("--debug-dir", required=True)
    parser.add_argument("--page-delay-ms", type=int, default=3500)
    parser.add_argument("--max-pages", type=int, default=12)
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--manual-recovery", action="store_true")
    args = parser.parse_args()

    debug_dir = ensure_dir(args.debug_dir)
    args.debug_dir_path = debug_dir
    output_path = pathlib.Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    driver = build_driver(args)

    try:
        driver.get(args.url)
        time.sleep(max(args.page_delay_ms / 1000, 1.5))

        pages = []
        visited_urls = set()

        for page_number in range(1, max(args.max_pages, 1) + 1):
            body_text = capture_current_page(driver, args, page_number)
            current_url = driver.current_url

            if current_url in visited_urls:
                break

            visited_urls.add(current_url)
            pages.append(
                {
                    "pageNumber": page_number,
                    "url": current_url,
                    "bodyText": body_text,
                    "pageHtml": driver.page_source,
                }
            )

            if page_number >= args.max_pages:
                break

            time.sleep(max(args.page_delay_ms / 1000, 1.5))
            if not click_next_page(driver, args.timeout_ms):
                break

        payload = {
            "currentUrl": driver.current_url,
            "bodyText": pages[0]["bodyText"] if pages else "",
            "pages": pages,
        }
        output_path.write_text(json.dumps(payload), encoding="utf-8")
    finally:
        driver.quit()


if __name__ == "__main__":
    main()
