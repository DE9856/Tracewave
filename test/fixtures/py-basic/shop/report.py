from __future__ import annotations

from shop.orders import Order
from shop.pricing import total


class Formatter:
    def __init__(self, width: int = 28) -> None:
        self.width = width

    def money(self, amount: float) -> str:
        return f"${amount:,.2f}"

    def row(self, label: str, amount: float) -> str:
        value = self.money(amount)
        return f"{label:<{self.width - len(value)}}{value}"


def summarize(orders: list[Order]) -> dict[str, float]:
    report: dict[str, float] = {}
    for order in orders:
        report[order.customer] = report.get(order.customer, 0.0) + total(order)
    return report


def print_report(report: dict[str, float]) -> None:
    fmt = Formatter()
    for customer, amount in sorted(report.items()):
        print(fmt.row(customer, amount))
    print(fmt.row("TOTAL", sum(report.values())))
