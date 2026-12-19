const { total } = require('./lib/cart');

function main() {
  const items = [2, 3.255];
  const sum = total(items);
  console.log(`total ${sum}`);
}

main();
