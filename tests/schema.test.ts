import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const read = (relative: string) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

test("共用 D1：所有 SQL 只引用 mc_status_ 前缀的表", () => {
  const migrations = readdirSync(new URL("../migrations/", import.meta.url))
    .filter((name) => name.endsWith(".sql"))
    .map((name) => read(`../migrations/${name}`))
    .join("\n");
  const storeSource = read("../worker/lib/store.ts");
  const allSql = `${migrations}\n${storeSource}`;

  // 捕获 UPDATE/FROM/INTO/JOIN/TABLE 后面的表名，不允许再出现无前缀的旧表名。
  const references = [
    ...allSql.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+([a-z_][a-z0-9_]*)/gi),
  ].map((match) => match[1].toLowerCase());

  assert.ok(references.length > 0);
  for (const table of references) {
    if (table === "if" || table === "not" || table === "exists" || table === "set") continue;
    assert.ok(
      table.startsWith("mc_status_"),
      `SQL 引用了未加 mc_status_ 前缀的表：${table}`,
    );
  }
  assert.doesNotMatch(storeSource, /\bUPDATE\s+servers\b/i);
  assert.match(storeSource, /\bUPDATE\s+mc_status_servers\b/);
});

test("wrangler 配置使用共享库、独立迁移记录表和单一 DB 绑定", () => {
  const config = read("../wrangler.jsonc");
  assert.match(config, /"database_name":\s*"mc-apps-db"/);
  assert.match(config, /"migrations_table":\s*"mc_status_migrations"/);
  assert.match(config, /"binding":\s*"DB"/);
  assert.equal((config.match(/"binding":\s*"DB"/g) || []).length, 1);
  assert.doesNotMatch(config, /"binding":\s*"mc_apps_db"/);
});
