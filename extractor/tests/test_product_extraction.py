import unittest

from product_extraction import extract_products


class ProductExtractionTests(unittest.TestCase):
    def test_purchase_link_and_price_are_evidence_grounded(self):
        caption = '상품명: 린넨 셔츠\n가격: 39,000원\n구매 https://shop.example.com/shirt'
        self.assertEqual(extract_products(caption, category='shopping'), [{
            'name': '린넨 셔츠', 'price': '39,000원', 'url': 'https://shop.example.com/shirt'}])

    def test_missing_link_is_not_invented_and_non_shopping_is_ignored(self):
        self.assertEqual(extract_products('구매는 프로필 링크에서\n제품명: 머그컵',
                                          category='shopping'), [{
            'name': '머그컵', 'price': '', 'url': ''}])
        self.assertEqual(extract_products('서울 카페 지도 https://map.example.com/cafe'), [])

    def test_rejects_private_and_social_urls(self):
        caption = ('제품명: 컵\n구매 http://localhost/private\n'
                   'https://www.instagram.com/p/abc/\nhttps://shop.example.com/cup')
        self.assertEqual([item['url'] for item in extract_products(caption, category='shopping')],
                         ['https://shop.example.com/cup'])

    def test_reads_product_details_from_image_text(self):
        rows=[{'lines':['상품명: 울 코트','가격 129,000원','https://shop.example.com/coat']}]
        self.assertEqual(extract_products('', rows, category='shopping'), [{
            'name':'울 코트','price':'129,000원','url':'https://shop.example.com/coat'}])
