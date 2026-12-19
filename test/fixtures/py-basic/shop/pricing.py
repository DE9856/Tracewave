from __future__ import annotations

from shop.orders import Order

DISCOUNTS = {"SAVE10": 0.10, "BULK": 0.15}
TAX_RATE = 0.08


def total(order: Order) -> float:
    amount = apply_discount(order.subtotal(), order.code)
    return round(amount + tax(amount), 2)


def apply_discount(amount: float, code: str) -> float:
    return amount * (1 - DISCOUNTS.get(code, 0.0))


def tax(amount: float) -> float:
    return amount * TAX_RATE
