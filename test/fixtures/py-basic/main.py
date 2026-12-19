"""Tiny order-report program used as a Tracewave fixture."""

from shop.orders import load_orders
from shop.report import print_report, summarize


def main():
    orders = load_orders(DATA)
    report = summarize(orders)
    print_report(report)


DATA = """\
1001,alice,widget,3,2.50,SAVE10
1002,bob,gadget,1,19.99,
1003,carol,widget,10,2.50,BULK
"""

if __name__ == "__main__":
    main()
