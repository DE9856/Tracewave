const { round } = require('./money');

function total(items) {
  return round(items[0] + items[1]);
}

module.exports = { total };
