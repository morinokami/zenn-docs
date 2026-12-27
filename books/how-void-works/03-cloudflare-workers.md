---
title: "Cloudflare Workers と Vite"
---

Void のアプリケーションは、デフォルトでは Cloudflare Workers の上で動きます。また、開発中であっても、本番と同じランタイムによりコードを実行できます。この章ではまだ Void を使わず、Cloudflare 公式の Vite プラグインにより Worker を動かし、Void の土台になっているしくみについて確認します。

## この章のゴール

- Cloudflare Workers の実行モデル（`fetch` ハンドラーと `env`）を理解する
- workerd、Miniflare、`cf` の関係を整理する
- `@cloudflare/vite-plugin` が、Vite の「Worker 用の環境」の中で Worker を動かしていることを確かめる
- アプリケーションのビルド時に出力される `index.js` と `worker.config.json` の役割を理解する

## Cloudflare Workers とは何か

[Cloudflare Workers](https://developers.cloudflare.com/workers/) は、Cloudflare の世界中のデータセンターでコードを動かすことができるサーバーレスの実行環境です。以下にその特徴を 3 つ挙げます。

### 1. ウェブ標準の API を使う

Worker は、Node.js の `http` モジュールではなく、ブラウザと同じ `Request`、`Response`、`fetch()` などのウェブ標準 API により記述します。たとえば一番小さな Worker は次のようになります:

```ts
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return new Response("Hello!");
  },
};
```

「`fetch` メソッドをもつオブジェクトをデフォルトエクスポートする」というのが Worker の基本的な書き方です。リクエストが来るたびに `fetch` が呼ばれ、そこから返された `Response` がクライアントに届きます。

### 2. リソースは「バインディング」から受け取る

`fetch` の 2 番目の引数 `env` には、その Worker が利用できるリソースが入っています。たとえば KV（キー・バリュー型ストレージ）を `KV` という名前で使うように設定すると、`env.KV.get("key")` のようにして使うことができます。この「名前をリソースにつなぐしくみ」をバインディング（[binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/)）と呼びます。KV、D1（SQLite のデータベース）、R2（オブジェクトストレージ）、Queues、環境変数やシークレット、そして静的アセットを配信する `ASSETS` も、すべてバインディングとして `env` に入ってきます。

バインディングは、Worker の設定で宣言します。データベースやストレージを使うために、コードの中で接続先の URL や API キーを渡して SDK のクライアントを作る必要はありません。「どのバインディングをもつか」については Worker の設定で決まっており、実行中に増やすことはできません。この性質が、第 7 章の「リソース推論」（resource inference）において重要になります。

### 3. ランタイムの挙動を日付で固定する

Workers のランタイムは継続的に更新されていますが、勝手に挙動が変わると既存の Worker が壊れてしまう可能性があります。そこで、設定の [`compatibilityDate`](https://developers.cloudflare.com/workers/configuration/compatibility-dates/) に日付を指定しておくと、Worker をその日付時点の挙動に固定することができます。また [`compatibilityFlags`](https://developers.cloudflare.com/workers/configuration/compatibility-flags/) により、個別の機能を有効化できます。たとえば `nodejs_compat` を付けると Node.js 互換の API を利用できるようになります。ただし、多くのフラグにはデフォルトで有効になる日付が決まっており、`nodejs_compat` は、`compatibilityDate` が `2026-08-04` 以降であれば[デフォルトで有効になります](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)。本書では `compatibilityDate` を `2026-10-01` にしているため、第 7 章で使う `node:async_hooks` の `AsyncLocalStorage` も、フラグを付けずに使うことができます。

## workerd、Miniflare、`cf`

Workers の周辺には似た名前のツールがいくつか出てくるため、ここで整理しておきます:

| 名前 | 何をするものか |
| --- | --- |
| [workerd](https://github.com/cloudflare/workerd) | Workers の本番環境でも使われているランタイム（実行エンジン）。オープンソースで、ローカルでも動かすことができる |
| [Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/) | workerd を使って、KV や D1 などのバインディングまで含めた Workers の環境をローカルで再現するシミュレーター |
| [`cf`](https://developers.cloudflare.com/cf/) | Cloudflare の公式 CLI。`cf dev`（ローカル実行）、`cf deploy`（デプロイ）、`cf kv namespaces create`（リソース作成）など。設定ファイルは `cloudflare.config.ts` |

Workers の CLI としては、`cf` より前からある [Wrangler](https://developers.cloudflare.com/workers/wrangler/) も使われています。Wrangler の設定ファイルは `wrangler.jsonc` で、`compatibility_date` や `kv_namespaces` のように、項目の名前や書き方が `cloudflare.config.ts` とは異なります。本書では `cf` を使いますが、Void の設定は Wrangler の形式に沿っているため、「Void の実装」には Wrangler の形式の名前も出てきます。

以前は `wrangler dev` によりローカル実行するのが一般的でしたが、フロントエンドを Vite で開発している場合は、Vite の開発サーバーと Wrangler を別々に動かす必要がありました。それを 1 つにまとめたのが、次に紹介する Cloudflare の Vite プラグインです。

## `@cloudflare/vite-plugin` のしくみ

[`@cloudflare/vite-plugin`](https://developers.cloudflare.com/workers/vite-plugin/) は、第 2 章で紹介した Environment API を使って、Vite の中に Worker 用の環境を追加します。この環境のモジュールランナーは、Node.js ではなく workerd の中で動きます:

```mermaid
sequenceDiagram
  participant B as ブラウザ/curl
  participant V as Vite の開発サーバー（Node.js）
  participant W as workerd（Miniflare）
  Note over V,W: 開発サーバーの起動時
  W->>V: src/worker.ts をください（モジュールランナー）
  V-->>W: 変換済みのコード
  Note over B,W: リクエストのたび
  B->>V: GET /
  V->>W: リクエストを転送
  W->>W: fetch(request, env) を実行
  W-->>V: Response
  V-->>B: Response
```

- Worker のコードは、workerd の中のモジュールランナーが、Vite から変換済みのモジュールとして取ってきます。つまり、Vite のプラグイン（仮想モジュールを提供するものなど）が、Worker のコードにもそのまま適用されます
- リクエストは Vite の開発サーバーが受け取り、Worker に転送します
- バインディングは Miniflare がローカルに用意します

開発中から本番と同じ workerd の上でコードが動くため、「ローカルでは動いたのに本番では動かない」という事態が起きにくくなります。Void はこのプラグインを内部で使っており、`void dev` のような独自の開発サーバーはもっていません。Void のアプリケーションは、Vite の開発サーバーの上でそのまま動きます。

ビルドでは、Worker のコードをバンドルし、デプロイに必要な設定を `worker.config.json` として一緒に出力します。`cf deploy` は、その出力をそのまま Cloudflare にアップロードできます。

## Worker を動かしてみる

第 2 章の `vite-basics` とは別のプロジェクトにするため、`vite-basics` の外に新しいディレクトリを作成します:

```sh
mkdir workers-basics
cd workers-basics
```

`package.json` を作成します:

<!-- file: code/how-void-works/ch03/package.json -->
```json:package.json
{
  "name": "workers-basics",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview"
  },
  "devDependencies": {
    "@cloudflare/vite-plugin": "^2.2.3",
    "@cloudflare/workers-types": "^5.20261223.1",
    "@types/node": "^26.6.12",
    "cf": "^1.4.0",
    "typescript": "^7.1.2",
    "vite": "^8.4.6"
  }
}
```
<!-- /file -->

ここでは次の点を押さえておいてください:

- `@cloudflare/vite-plugin` が Cloudflare の Vite プラグインです
- `cf` はビルドしたものをデプロイする際に使います（この章ではデプロイまではしません）
- `@cloudflare/workers-types` は、`KVNamespace` などの Workers の型定義です

パッケージをインストールしておきます:

```sh
npm install
```

### Worker のコード

続いて `src/worker.ts` を作成します。このファイルには、`/count` にアクセスするたびに KV のカウンターを増やし、それ以外のパスでは挨拶を返す Worker を記述します。まずは、`src` ディレクトリを作成しておきます:

```sh
mkdir src
```

`worker.ts` を作成します:

<!-- file: code/how-void-works/ch03/src/worker.ts -->
```ts:src/worker.ts
// `virtual:build-info` は vite.config.ts のプラグインが生成する仮想モジュール
import buildInfo from "virtual:build-info";

// Worker からアクセス可能な「バインディング」の型。KV は vite.config.ts で設定する
type Env = {
  KV: KVNamespace;
};

export default {
  // Worker は「Request を受け取って Response を返す関数」をもつオブジェクトをエクスポートする
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/count") {
      // KV に訪問回数を保存する
      const count = Number((await env.KV.get("count")) ?? 0) + 1;
      await env.KV.put("count", String(count));
      return Response.json({ count });
    }

    return new Response(
      [
        `こんにちは！ このコードは ${navigator.userAgent} の上で動いています。`,
        `仮想モジュールを生成した Vite 環境: ${buildInfo.environment}`,
        `生成した時刻: ${buildInfo.generatedAt}`,
      ].join("\n"),
      { headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  },
};
```
<!-- /file -->

`navigator.userAgent` は、workerd の上では `"Cloudflare-Workers"` になります。本当に Workers のランタイムで動いているかを確かめるために表示しています。`virtual:build-info` は、この後 `vite.config.ts` で定義する仮想モジュールです。TypeScript はこのモジュールを知らないため、第 2 章の `src/virtual-notes.d.ts` と同じように、`src/env.d.ts` で型を宣言しておきます:

<!-- file: code/how-void-works/ch03/src/env.d.ts -->
```ts:src/env.d.ts
declare module "virtual:build-info" {
  const buildInfo: { environment: string; generatedAt: string };
  export default buildInfo;
}
```
<!-- /file -->

### Vite の設定

`vite.config.ts` を作成します:

<!-- file: code/how-void-works/ch03/vite.config.ts -->
```ts:vite.config.ts
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

/** Worker からインポート可能な仮想モジュールを提供する、小さなプラグイン */
function buildInfoPlugin(): Plugin {
  return {
    name: "build-info",
    resolveId(id) {
      if (id === "virtual:build-info") {
        return "\0virtual:build-info";
      }
    },
    load(id) {
      if (id === "\0virtual:build-info") {
        // this.environment.name により、どの Vite 環境のためのモジュールかがわかる
        return `export default ${JSON.stringify({
          environment: this.environment.name,
          generatedAt: new Date().toISOString(),
        })};`;
      }
    },
  };
}

export default defineConfig({
  plugins: [
    buildInfoPlugin(),
    cloudflare({
      // Worker を動かす Vite 環境の名前
      viteEnvironment: { name: "worker" },
      // 本来 cloudflare.config.ts に記述する Worker の設定を、ここで直接指定できる
      config: () => ({
        worker: {
          name: "workers-basics",
          entrypoint: "./src/worker.ts",
          compatibilityDate: "2026-10-01",
          env: { KV: { type: "kv", id: "local" } },
        },
      }),
    }),
  ],
});
```
<!-- /file -->

ここでのポイントは、`cloudflare()` に渡しているオプションです:

- `viteEnvironment: { name: "worker" }`: Worker 用の Vite 環境の名前です
- `config`: 設定全体を返す関数です。本来は `cloudflare.config.ts` に記述する Worker の設定を、ここで直接指定しています。`worker` の `entrypoint` が Worker のエントリファイル、`env` がバインディングです。`env` に `KV: { type: "kv", ... }` と記述すると、KV を `env.KV` として使うことができます

KV のバインディングの `id: "local"` に注目してください。本番の KV ネームスペース（KV の 1 つの保存領域）には Cloudflare が発行した ID が必要ですが、ローカルの Miniflare では ID は何でもよいため、仮の値を入れています。

Void にとって重要なことは、設定ファイルに記述する代わりに、プログラムで設定を組み立てて渡すことができるという点です。Void はソースコードを解析した結果から、この `config` を自動で組み立てています（第 4・7 章）。

`tsconfig.json` も作成しておきます。Worker のコードには DOM の型ではなく Workers の型を使います:

<!-- file: code/how-void-works/ch03/tsconfig.json -->
```json:tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "types": ["@cloudflare/workers-types"]
  },
  "include": ["src"]
}
```
<!-- /file -->

### 開発サーバーを起動する

次のコマンドを実行して、開発サーバーを起動します:

```sh
npm run dev
```

別のターミナルから Worker の出力を確認します:

```
$ curl http://localhost:5173/
こんにちは！ このコードは Cloudflare-Workers の上で動いています。
仮想モジュールを生成した Vite 環境: worker
生成した時刻: 2026-11-06T11:04:04.636Z
```

`Cloudflare-Workers` と表示されました。これにより、Vite の開発サーバー経由で、Worker のコードが workerd の上で動いていることがわかります。

出力の 2 行目にも注目してください。第 2 章の `notes` プラグインでは `this.environment.name` が `client` でしたが、今回は `worker` になっています。`build-info` プラグインの `load` が、Worker 用の環境のために呼ばれたということです。仮想モジュールは Worker のコードからもまったく同じように使うことができます。

KV も試しましょう:

```sh
curl http://localhost:5173/count
# {"count":1}
curl http://localhost:5173/count
# {"count":2}
```

KV のデータは `.cloudflare/state/v3/kv` に保存されているため、開発サーバーを再起動しても値は残ります。

:::message
起動時に ``Unable to fetch the `Request.cf` object!`` という警告が出ることがあります。`request.cf`（リクエスト元の国などの情報）の値を Cloudflare から取得できなかったという意味で、ネットワークが制限された環境では表示されます。動作には影響しません。
:::

## ビルドとプレビュー

開発サーバーを止めて、ビルドします:

```
$ npm run build
vite v8.4.6 building worker environment for production...
✓ 5 modules transformed.
.cloudflare/output/v1/workers/default/bundle/index.js  0.83 kB │ gzip: 0.56 kB
✓ built in 21ms
```

`building worker environment` と表示されている通り、ビルドも環境ごとにおこなわれます。出力先は、第 2 章の `dist/` ではなく `.cloudflare/output/v1/` です。その中の `workers/default/` に、Worker のコードと設定が出力されます:

- `bundle/index.js`: バンドルされた Worker のコード。仮想モジュールの中身も含まれています
- `worker.config.json`: デプロイ用の設定。`vite.config.ts` で渡した `config` をもとに、Cloudflare のプラグインが出力したものです

`worker.config.json` の中身を整形すると、次のようになっています:

```json
{
  "name": "workers-basics",
  "compatibilityDate": "2026-10-01",
  "env": { "KV": { "type": "kv", "id": "local" } },
  "manifest": { "type": "partial", "mainModule": "index.js", "modules": {} }
}
```

`entrypoint` がなくなり、代わりに `manifest` が追加されています。`mainModule` は、`bundle/` の中のどのファイルが Worker のエントリかを表わします。

`cf` は、この `.cloudflare/output/v1/` の中身を読み取ってデプロイします。プロジェクトのルートで [`npx cf deploy --prebuilt`](https://developers.cloudflare.com/cf/projects/#deploy-a-prebuilt-build) を実行すると、ビルド結果がそのままデプロイされます（第 12 章で使用します）。`--prebuilt` は「ビルドは Vite が済ませたため、`cf` はもうビルドしなくてよい」という意味です。付けずに実行すると、`cf` は `cloudflare.config.ts` がないこのプロジェクトを自動で設定しようとするため、注意してください。

ビルド結果をローカルの workerd で動かすには、`vite preview` を使います:

```sh
npm run preview
# 別のターミナルで
curl http://localhost:4173/
```

`vite preview` も、Cloudflare のプラグインのおかげで、ビルド済みの `index.js` を Node.js ではなく workerd で実行します。そのため、デプロイする前に、本番に近い状態でビルド結果の動作をローカルで確かめることができます。第 12 章でも、chibivoid のビルド結果を `vite preview` により確かめます。

:::message
ここで `npx cf deploy --prebuilt` を実行するとデプロイを試すことができますが、KV の `id` が仮の値（`local`）のままであるため失敗します。Cloudflare 上に KV ネームスペースを作ってその ID を設定に記述するか、`id` を省略して、[デプロイ時に `cf` に自動で作らせる](https://developers.cloudflare.com/cf/projects/#deploy)必要があります。chibivoid では、この「リソースを作って ID を設定に入れる」作業を、第 12 章で作る `chibivoid deploy` が自前でおこないます。
:::

## まとめ

- Worker のエントリファイルは、基本的に「`fetch(request, env, ctx)` をもつオブジェクト」をデフォルトエクスポートする。`fetch` は、リソースを `env` のバインディングとして受け取る
- バインディングは設定で宣言するもので、実行中に増やすことはできない
- `@cloudflare/vite-plugin` は Vite に Worker 用の環境を追加し、開発中もビルド後も workerd 上でコードを実行する
- Worker の設定は `cloudflare.config.ts` に記述する代わりに、`cloudflare({ config })` によりプログラムから渡すことができる
- ビルドすると、Worker のコードと `worker.config.json` が `.cloudflare/output/v1/` に出力される

## Void の実装

`packages/void/src/plugin-cloudflare.ts` は、`@cloudflare/vite-plugin` を包む関数 `cloudflare()` を定義しています。`voidPlugin()` は、メタフレームワークを使わないアプリケーションでこれを呼ぶ際に、主に次のものを渡しています:

- `viteEnvironment: { name: 'void_worker' }`（`plugin-worker-environment.ts` の `DEFAULT_WORKER_ENVIRONMENT_NAME`）
- `config: mergeBindings`（推論したバインディングを、利用者が記述した設定とマージする関数。中身は `plugin-worker-bindings.ts` の `mergeWorkerBindings()`）

Void ではさらに、Worker のビルド出力先を `dist/ssr` に変える設定（`createDefaultWorkerEnvironmentPlugin()`）も加わっています。

また、Void も `@cloudflare/vite-plugin` の 2 系を使っていますが、設定とビルド結果については Wrangler の形式を保っています。`cloudflare()` は、`main` や `kv_namespaces` などの Wrangler の形式の設定を、`toNativeCloudflareConfig()` により `cloudflare.config.ts` の形式に変換してからプラグインに渡します。そしてビルドの最後に、`.cloudflare/output/v1/` に出力された Worker のコードと静的アセットを `dist/ssr` と `dist/client` にコピーし、`dist/ssr` に `wrangler.json` を書き出します。

次の章から、いよいよ chibivoid を作り始めます。Worker 用の環境名は、Void の `void_worker` にならって `chibivoid_worker` を使っていきます。
