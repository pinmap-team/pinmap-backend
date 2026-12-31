"""Extract only purchase details explicitly present in post text or OCR."""
import re
from urllib.parse import urlparse

SHOPPING = re.compile(r'상품|제품|구매|주문|판매|쇼핑|가격|스토어|패션|의류|셔츠|드레스|신발|shop|buy|product|shirt|shoes|₩|원\b', re.I)
NAME = re.compile(r'(?:상품명|제품명|제품|상품|product(?: name)?)\s*[:：]\s*(.{2,80})', re.I)
PRICE = re.compile(r'(?:₩\s*|KRW\s*|가격\s*[:：]?\s*)([0-9][0-9,]{2,})(?:\s*원)?|([0-9][0-9,]{2,})\s*원', re.I)
URL = re.compile(r'https?://[^\s<>"\']+|www\.[^\s<>"\']+', re.I)


def safe_url(raw):
    value = raw.rstrip('.,;!?)\]}>')
    if value.startswith('www.'):
        value = 'https://' + value
    try:
        parsed = urlparse(value)
        host = (parsed.hostname or '').lower()
        if (parsed.scheme not in ('http', 'https') or parsed.username or parsed.password
                or not host or '.' not in host or len(value) > 250
                or host in ('localhost', '127.0.0.1')
                or host.endswith(('.local', '.internal', '.instagram.com', '.youtube.com'))
                or host in ('instagram.com', 'youtube.com', 'youtu.be')):
            return ''
        return value
    except ValueError:
        return ''


def extract_products(caption, rows=(), ai_title='', category=''):
    lines = [line.strip() for line in str(caption or '').splitlines() if line.strip()][:160]
    for row in rows or ():
        lines.extend(str(line).strip() for line in row.get('lines', [])[:15] if str(line).strip())
    lines = lines[:240]
    if category != 'shopping' and not SHOPPING.search('\n'.join(lines)):
        return []
    names = [(index, match.group(1).strip()) for index, line in enumerate(lines)
             if (match := NAME.search(line))]
    prices = [(index, (match.group(1) or match.group(2)) + '원') for index, line in enumerate(lines)
              if (match := PRICE.search(line))]
    links = [(index, url) for index, line in enumerate(lines) for raw in URL.findall(line)
             if (url := safe_url(raw))]
    default_name = names[0][1] if names else (str(ai_title or '').strip()[:80] if category == 'shopping' else '')
    default_price = prices[0][1] if prices else ''
    products = []
    for index, url in links:
        if any(item['url'] == url for item in products):
            continue
        name = min(names, key=lambda entry: abs(entry[0] - index))[1] if names else default_name
        price = min(prices, key=lambda entry: abs(entry[0] - index))[1] if prices else default_price
        products.append({'name': name or urlparse(url).hostname, 'price': price, 'url': url})
        if len(products) == 3:
            break
    # A price alone on a cafe or event post is a menu or ticket price, not a product.
    if not products and (default_name or (default_price and category == 'shopping')):
        products.append({'name': default_name or '상품 정보', 'price': default_price, 'url': ''})
    return products
