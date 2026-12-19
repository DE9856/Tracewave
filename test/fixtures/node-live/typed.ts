interface Item {
  name: string;
  price: number;
}

function price(item: Item): number {
  return item.price;
}

function total(items: Item[]): number {
  let sum = 0;
  for (const item of items) sum += price(item);
  return sum;
}

console.log(`total ${total([{ name: 'a', price: 2 }, { name: 'b', price: 5 }])}`);
