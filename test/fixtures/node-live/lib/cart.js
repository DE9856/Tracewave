class Cart {
  constructor() {
    this.items = [];
  }

  add(price) {
    this.items.push(price);
    return this;
  }

  total() {
    return this.items.reduce((sum, p) => sum + p, 0);
  }
}

module.exports = { Cart };
