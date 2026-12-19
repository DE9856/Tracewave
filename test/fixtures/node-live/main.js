const { Cart } = require('./lib/cart');

function main() {
  const cart = new Cart();
  for (let i = 1; i <= 3; i++) cart.add(i);
  console.log(`total ${cart.total()}`);
}

main();
