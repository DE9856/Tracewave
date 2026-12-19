from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Order:
    id: int
    customer: str
    item: str
    quantity: int
    unit_price: float
    code: str

    def subtotal(self) -> float:
        return self.quantity * self.unit_price


def load_orders(text: str) -> list[Order]:
    return [parse_line(line) for line in text.splitlines() if line.strip()]


def parse_line(line: str) -> Order:
    order_id, customer, item, quantity, price, code = (f.strip() for f in line.split(","))
    return Order(int(order_id), customer, item, int(quantity), float(price), code)
