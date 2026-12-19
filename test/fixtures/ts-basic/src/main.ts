import { greet, shout } from './greet';

export function main(): void {
  const names = ['Ada', 'Grace'];
  for (const name of names) {
    console.log(shout(greet(name)));
  }
}

main();
