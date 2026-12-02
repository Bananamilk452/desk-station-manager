// `docker compose exec gateway pnpm cli <command>` 진입점.
// reset-password 등 실제 명령은 1단계(T1.24)에서 추가한다.
const commands: Record<string, { description: string; run: (args: string[]) => Promise<void> }> =
  {};

async function run(argv: string[]): Promise<number> {
  const [name, ...args] = argv;
  const command = name === undefined ? undefined : commands[name];
  if (command === undefined) {
    console.log("사용법: pnpm cli <command>\n\n명령:");
    for (const [key, c] of Object.entries(commands)) console.log(`  ${key}  ${c.description}`);
    if (Object.keys(commands).length === 0) console.log("  (아직 없음)");
    return name === undefined ? 0 : 1;
  }
  await command.run(args);
  return 0;
}

process.exitCode = await run(process.argv.slice(2));
