// Calls for a while, then blocks the event loop in a loop with no calls.
function step(i) {
  return i * 2;
}

function work(ms) {
  const end = Date.now() + ms;
  let x = 0;
  while (Date.now() < end) x += step(x % 7);
  return x;
}

function spin(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // nothing
  }
}

work(400);
spin(700);
console.log('done');
