function parse(text) {
  const n = Number(text);
  if (Number.isNaN(n)) throw new Error(`not a number: ${text}`);
  return n;
}

function safeParse(text) {
  try {
    return parse(text);
  } catch {
    return 0;
  }
}

function boom() {
  return null.missing;
}

let sum = 0;
for (const t of ['1', 'x', '2', 'y']) sum += safeParse(t);
console.log(`sum ${sum}`);
boom();
