from unittest import TestCase
from unittest.mock import patch
import frappe
from atelier import api  # noqa: F401  (loads first: api and profitability import each other)
from atelier import profitability as profit


class ProfitabilityTest(TestCase):
    def test_split_and_rounding(self):
        rows = [dict(invoice="A", service="design", sale=10001, direct=2000, missing=[]),
                dict(invoice="A", service="print", sale=5000, direct=1000, missing=[])]
        result = profit.statement(rows, 2000)
        self.assertEqual((result["invoices"], result["net"], result["share"], result["remainder"]),
                         (1, 10001, 5000, 1))
        self.assertEqual(profit.statement(rows, 20000)["share"], 0)
        rows[0]["missing"] = ["time"]
        self.assertIsNone(profit.statement(rows, 0)["share"])
        self.assertIsNone(profit.statement([], 0)["net"])

    def test_cost_once_across_lines_and_returns(self):
        cuts = [(0,33), (33,67), (67,100)]
        parts = [profit.portion(10001,a,b,100) for a,b in cuts]
        self.assertEqual(sum(parts), 10001)
        self.assertEqual(profit.portion(10001,100,67,100), -parts[2])
        self.assertEqual(profit.portion(10001,100,120,100), 0)

    def test_stock_replaces_quoted_material_and_ink(self):
        plan = "test"
        row = frappe._dict(service="print",plan=plan)
        issue = frappe._dict(purpose="Material Issue",press="roll",line_id="x",area=5,allocated=12000,voucher_type="Stock Entry")
        quote = dict(signature=profit.sha256(plan.encode()).hexdigest(),
                     result=dict(parts=dict(material=140,ink=20,reserve=10,printing=30,cutting=5,labour=10)))
        self.assertEqual(profit.execution_cost(row, {}, quote, [issue], {"roll":{"rate":3}}),
                         (12000,4500,1500,[]))
        self.assertTrue(profit.execution_cost(row, {}, quote, [issue], {})[-1])

    def test_report_and_annotation_are_restricted(self):
        with patch("atelier.simple.app_role",return_value="staff"):
            for method,args in [(profit.profitability,("2026-12-01",)),(profit.classify_service,("A","print"))]:
                with self.assertRaises(frappe.PermissionError):
                    method(*args)

    def test_prepaid_contract(self):
        from datetime import date
        months = [date(2026+i//12,1+i%12,1) for i in range(25)]
        for start in ("2026-09-06","2026-01-31","2026-12-01"):
            self.assertEqual(sum(profit.rent_month(m,start,False) for m in months),60000000)
        self.assertIsNone(profit.rent_month(months[11],None,False))
        self.assertIsNone(profit.rent_month(months[11],"2026-09-06",True))
        self.assertEqual(profit.rent_month(months[11],"2026-09-06",False),5000000)

    def test_pricing_only_reserve_and_period(self):
        from atelier import labour
        base = dict(design=0,finish=0,print=100,admin=0)
        p = dict(team=[dict(name="Design",count=1,amount=50000)],
                 devices=[dict(base,name="Printer",amount=40000,months=4,reserve=500)],
                 expenses=[dict(base,name="Plan",amount=12000,period=12)])
        config = dict(labour.DEFAULTS,**labour.operating_inputs(p),manualHour=0,productivePct=100)
        self.assertEqual(labour.calculate(config,"2026-12")["shares"]["print"],11500)
