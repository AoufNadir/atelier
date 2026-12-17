from atelier.quote_economy import chat,normalize_request
from unittest.mock import patch
data=dict(margins=dict(Individual=40,Company=30),services=[],materials=[dict(item_code='A',item_name='Vinyl 1.06*50m',rate=198.11,stock_uom='م²',available=150)]+[dict(item_name='encre '+c,stock_uom='قارورة',rate=4000) for c in 'CMYK'])
for n,line in [(1000,'ألف ملصق 4 ب 5 سم مع القص'),(12000,'ملصق بمقاس 39*48 مم طباعة وقص على اتوكولون كمية 12000'),(18000,'ثمنطاش ألف ستيكر 39 على 48 مم بالديكوب'),(18000,'18 الف ملصق 39x48 مم مع قص'),(12000,'stickers 39 par 48 mm découpe qté 12 000')]:
 with patch('atelier.quote_economy.ask') as remote:
  r=chat([line],data,{'enabled':True})
  remote.assert_not_called()
 assert r['qty']==n and r['total']>0 and 'مع القص' in r['title']
 print(normalize_request(line),r.get('qty'),r.get('total'),r.get('title'),r.get('answer','')[:65])
