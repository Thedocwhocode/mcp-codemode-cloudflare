// Pergunta no terminal; com hidden, o que é digitado não aparece.
import { createInterface } from 'node:readline';

export function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // O prompt sai uma vez, antes; durante a leitura nada é escrito (o readline redesenha a linha a
      // cada Backspace, prompt + o que foi digitado, e isso mostraria a key).
      process.stdout.write(question);
      rl._writeToOutput = () => {};
    }
    rl.question(hidden ? '' : question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}
