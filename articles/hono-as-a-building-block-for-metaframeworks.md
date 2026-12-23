---
title: "メタフレームワークと Hono"
emoji: "🔥"
type: "idea" # tech: 技術記事 / idea: アイデア
topics: ["hono", "astro", "void"]
published: true
---

この記事は [Hono Advent Calendar 2026](https://qiita.com/advent-calendar/2026/hono) の 23 日目の記事です。


## はじめに

この記事の読者の多くは、Hono をウェブアプリケーションを作るためのフレームワークとして認識していると思います。実際、筆者もこれまで Hono を使っていくつかのアプリケーションを作成してきました。しかし、こうした「ウェブアプリケーションフレームワークとしての Hono」という側面とは異なる、「メタフレームワークの構成要素としての Hono」という潮流が 2026 年に入って目立つようになってきたことに、筆者は関心をもっています。

この記事では、筆者が開発に携わっている [Astro](https://astro.build/) と [Void](https://void.cloud/) という 2 つのメタフレームワーク^[Astro では Maintainer、Void では Core Contributor として活動しています。最近は Void に時間を割きがちです。]を例として見ながら、両フレームワークにおいて Hono がどのような役割を果たしているのかについて紹介します。また、先日リリースされた [Hono v5](https://github.com/honojs/hono/releases/tag/v5.0.0) における興味深い動きについても紹介したいと思います。 

なお、この記事の執筆中に、Hono の作者である yusukebe さんによる以下の講演の前半部で、この記事とかなり近い内容が語られていることに気付きました:

https://www.cloudflare.com/connect/2026/session/hono-web-application-primitives-for-the-ai-era/

この記事は、上の講演の前半部を筆者なりの観点から述べ直したものといえます。また、講演の後半部では、AI 時代において Hono が有効であることが実験結果とともに主張されています。上の講演や、その後半部にあたる yusukebe さんの記事『[Agent DX 〜 AI時代にフレームワークHonoは必要か](https://zenn.dev/yusukebe/articles/3d3dc6605ca1b1)』もこの記事とあわせて見てもらえると、来年以降の Hono の進むべき道について思いを馳せることができ楽しいのではないかと思います。


## Astro の Advanced Routing と Hono

### Astro とは

Astro は、コンテンツが豊富なウェブサイトの作成に適したウェブフレームワークです。Islands Architecture のもとで静的なページの上に動的な要素を配置し、パフォーマンスとインタラクティビティの両立を図れることをひとつの特徴としていますが、SSR や Middleware、Endpoints などを活用し、サーバーサイドでも動作するようなアプリケーションを作成することも可能です。

Astro についてより詳しくは、公式ドキュメントを参照してください:

https://docs.astro.build/

### Advanced Routing と astro/hono

2026 年の 6 月にリリースされた Astro v7 において、Advanced Routing という機能が安定版として追加されました:

https://astro.build/blog/astro-7/

従来の Astro では、たとえばミドルウェアやリダイレクト、アクションなどからなるリクエスト処理の流れは基本的に Astro 自身が決定しており、それをユーザーが自由にコントロールすることはできませんでした。Advanced Routing では、このリクエストパイプラインを個別のプリミティブへと分解し、開発者が自由に組み合わせられるようになっています。たとえば以下の例では、必要な機能だけを選んで並べた上で、アクションの処理とページのレンダリングのあいだに独自のログ出力を差し込んでいます:

```ts:src/fetch.ts
import {
  FetchState,
  actions,
  middleware,
  pages,
  i18n,
} from 'astro/fetch';

export default {
  async fetch(request: Request): Promise<Response> {
    const state = new FetchState(request);

    const actionResponse = await actions(state);
    if (actionResponse) return actionResponse;

    // Custom logic between actions and page rendering
    console.log(`Rendering ${new URL(request.url).pathname}`);

    const response = await middleware(state, (s) => pages(s));
    return i18n(state, response);
  },
};
```

見てわかる通り、上の `src/fetch.ts` は、`fetch` メソッドをもつオブジェクトをエクスポートする構造になっています。ところで、Hono のアプリケーションも同じインターフェースを備えているため、このファイルからそのまま `export default` できることがわかります。そのため、`astro/hono` が提供するハンドラーをミドルウェアとして登録すれば、Astro のリクエスト処理の流れを Hono アプリケーションとしても記述できます^[この例のように `actions()` を `middleware()` より先に登録すると、アクションは `src/middleware.ts` のミドルウェアより先に実行されます（RPC 形式で呼び出された場合、ミドルウェアは実行されません）。アクションの認証などをミドルウェアでおこなっている場合は、`middleware()` を先に登録してください。]:

```ts:src/fetch.ts
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { actions, middleware, i18n, pages } from 'astro/hono';

const app = new Hono();

// Hono middleware
app.use(logger());

// Astro handlers (as Hono middleware)
app.use(actions());
app.use(middleware());
app.use(i18n());
app.use(pages());

export default app;
```

通常の Astro と Hono を組み合わせた場合との違いを図示すると、次のようになります:

```mermaid
---
config:
  flowchart:
    nodeSpacing: 4
    rankSpacing: 8
    padding: 10
---
flowchart TB
  title1@{ shape: text, label: "通常の Astro" }
  request1("HTTP Request")
  down1@{ shape: text, label: "↓" }
  subgraph astro[" "]
    astroTitle@{ shape: text, label: "Astro" }
    astroRule[" "]
    router1("独自のルーター")
    middleware1("Middleware")
    pages1("Actions / Pages")
    astroEnd[" "]
  end
  down2@{ shape: text, label: "↓" }
  response1("HTTP Response")

  title2@{ shape: text, label: "Astro + Hono" }
  request2("HTTP Request")
  down3@{ shape: text, label: "↓" }
  subgraph hono[" "]
    honoTitle@{ shape: text, label: "Hono" }
    honoRule[" "]
    router2("Hono Router")
    middleware2("Hono Middleware")
    handlers2("Astro Handlers")
    honoEnd[" "]
  end
  down4@{ shape: text, label: "↓" }
  response2("HTTP Response")

  title1 ~~~ request1 ~~~ down1 ~~~ astroTitle ~~~ astroRule ~~~ router1 ~~~ middleware1 ~~~ pages1 ~~~ astroEnd ~~~ down2 ~~~ response1
  title2 ~~~ request2 ~~~ down3 ~~~ honoTitle ~~~ honoRule ~~~ router2 ~~~ middleware2 ~~~ handlers2 ~~~ honoEnd ~~~ down4 ~~~ response2

  classDef heading font-weight:bold
  classDef outer fill:none,stroke:#808080,width:208px,x:-104px
  classDef inner fill:none,stroke:#808080,width:184px,x:-92px
  class title1,title2,astroTitle,honoTitle heading
  class request1,response1,request2,response2 outer
  class router1,middleware1,pages1,router2,middleware2,handlers2 inner
  style astro fill:#80808040,stroke:none,rx:5px,ry:5px
  style hono fill:none,stroke:#d97b43,rx:5px,ry:5px
  %% Rule は見出し下の線（箱の上辺だけを描画）、End は枠の下側の余白
  style astroRule fill:none,stroke:#808080,width:184px,x:-92px,height:9px,y:-4.5px,stroke-dasharray:184 202
  style honoRule fill:none,stroke:#808080,width:184px,x:-92px,height:9px,y:-4.5px,stroke-dasharray:184 202
  style astroEnd fill:none,stroke:none,height:1px,y:0px
  style honoEnd fill:none,stroke:none,height:1px,y:0px
```

このように、Astro では必要に応じて各機能を Hono の上で動かせるように設計されており、Hono のルーターやミドルウェアを Astro のリクエスト処理にそのまま組み込むことができます。ただし、Astro 自体が Hono に依存しているわけではありません。`astro/hono` は `astro/fetch` の各ハンドラーを Hono のミドルウェアとして使えるようにした薄いラッパーであり、Hono を使うかどうかはユーザーに委ねられています。一方、次に紹介する Void では、Hono はより根本的な役割を担っています。


## Void の基盤としての Hono

### Void とは

Void は、Cloudflare Workers 向けに作成されたフルスタックフレームワークです。厳密には、プロジェクトのスキャフォールドやデプロイ機能をもつ CLI や、Cloudflare 上に構築されたデプロイプラットフォームなども含めた全体像が Void なのですが、ここではフレームワークとしての Void に対応する SDK に焦点を絞って話を進めます。

Void についてより詳しくは、公式ドキュメントを参照してください:

https://void.cloud/

### defineHandler と defineMiddleware

Void では、`routes/` 以下にファイルを作成し、ファイル内で `defineHandler()` により定義したハンドラーを `GET` や `POST` といった名前でエクスポートすることにより、簡単にエンドポイントを定義することができます:

```ts
// routes/api/users/index.ts  →  GET + POST /api/users
import { users } from '@schema';
import { defineHandler } from 'void';
import { db } from 'void/db';

export const GET = defineHandler(async () => {
  return await db.select().from(users);
});

export const POST = defineHandler(async (c) => {
  const body = await c.req.json<{ name: string }>();
  await db.insert(users).values({ name: body.name });
  return { created: true };
});
```

このエンドポイントが定義された Void アプリケーションは、実際には Hono アプリケーションへと変換されます。具体的には、`routes/api/users/index.ts` に `GET` と `POST` が定義されているという情報から、`app.get('/api/users', routeHandler)` のような Hono のコードを、開発サーバーの起動時やビルド時に Vite プラグインによって生成しておき、それを Workers の環境で実行します^[筆者は、Void のしくみを学習するために『[作って学ぶ Void のしくみ](https://zenn.dev/morinokami/books/how-void-works)』という書籍も執筆しています。Void がどのように実装されているか詳しく知りたい場合は、そちらも参照してください。]。

Void はこのように、Hono が提供するルーティング機能というベースの上に、ファイルベースルーティングという規約を追加するかたちで実装されています。なお、上の `POST` ハンドラーが受け取っている引数 `c` は Hono の `Context` そのものであり、`c.req.json()` のような Hono の API をそのまま利用できます。

また、ミドルウェアは `middleware/` 以下に定義します:

```ts
// middleware/01.cors.ts
import { cors } from 'hono/cors';
import { defineMiddleware } from 'void';

export default defineMiddleware(
  cors({ origin: 'https://example.com' })
);
```

この例では、Hono が提供する既存のミドルウェアをそのまま利用している点に注目してください。`defineMiddleware()` は渡されたミドルウェアに型を付けるだけの関数であり、`middleware/` 以下のファイルは、先ほど述べた生成コードのなかで `app.use()` により登録されます。つまり、Void のミドルウェアは Hono のミドルウェアそのものであるため、Hono で慣れ親しんだミドルウェアをそのまま再利用できます。このように Void では、CORS、Bearer 認証、バリデーション、ストリーミングなどのために独自のしくみをすべて実装する必要がなく、Hono のエコシステムを活用できるのです。

以上により、Void 自身がファイルベースルーティングや型安全なハンドラーなどの高レベルな API を提供し、その背後で Hono が HTTP リクエストを処理するという構造が理解できたかと思います:

```mermaid
---
config:
  flowchart:
    nodeSpacing: 4
    rankSpacing: 8
    padding: 10
---
flowchart TB
  request("HTTP Request")
  down1@{ shape: text, label: "↓" }
  subgraph hono[" "]
    honoTitle@{ shape: text, label: "Hono" }
    router("Router")
    middleware("Middleware")
    context("Context")
    down2@{ shape: text, label: "↓" }
    subgraph layer[" "]
      layerTitle@{ shape: text, label: "Void の抽象化レイヤー" }
      routing("File-based Routing")
      gap1[" "]
      handler("defineHandler()")
      defineMiddleware("defineMiddleware()")
      gap2[" "]
      cloudContext("CloudContext")
      pages("Pages / SSR")
      gap3[" "]
      typedFetch("Typed Fetch")
      layerEnd[" "]
    end
    honoEnd[" "]
  end
  down3@{ shape: text, label: "↓" }
  response("HTTP Response")

  %% gap と End は位置合わせ用の見えないノード。リンクを書いた順が左右の並び順になる
  request ~~~ down1 ~~~ honoTitle ~~~ middleware
  router & middleware & context ~~~ down2 ~~~ layerTitle ~~~ gap1
  routing ~~~ defineMiddleware ~~~ pages
  gap1 ~~~ gap2 ~~~ gap3
  handler ~~~ cloudContext ~~~ typedFetch
  pages & gap3 & typedFetch ~~~ layerEnd ~~~ honoEnd ~~~ down3 ~~~ response

  classDef heading font-weight:bold
  classDef outer fill:none,stroke:#808080,width:436px,x:-218px
  classDef part fill:#80808040,stroke:none,width:124px,x:-62px
  classDef inner fill:none,stroke:#808080,width:180px,x:-90px
  classDef spacer fill:none,stroke:none,width:4px,x:-2px,height:1px,y:0px
  class honoTitle,layerTitle heading
  class request,response outer
  class router,middleware,context part
  class routing,handler,defineMiddleware,cloudContext,pages,typedFetch inner
  class gap1,gap2,gap3,layerEnd,honoEnd spacer
  style hono fill:none,stroke:#d97b43,rx:5px,ry:5px
  style layer fill:#80808040,stroke:none,rx:5px,ry:5px
  style honoEnd height:8px,y:-4px
```

### Hono CLI

Void が Hono を基盤としていることの恩恵は、アプリケーションの開発に利用できるツールにも及びます。

[Hono CLI](https://github.com/honojs/cli) は、主に AI コーディングエージェント向けに開発されている CLI ツールで、開発サーバーを明示的に起動することなく、Hono アプリケーションに対してリクエストを送信したり、登録されているルートの一覧を取得したりできます。実は、この Hono CLI は [Void にも対応](https://github.com/honojs/cli#using-hono-cli-with-void)しています。

まず、以下のコマンドにより Void のプロジェクトに Hono CLI を追加し、その使い方を `AGENTS.md` に書き込みます:

```sh
npx @hono/cli agent-init
```

その上で、次のようなコマンドを実行できます:

```sh
# ルートの一覧を取得
npx hono routes

# リクエストを送信
npx hono request /api/hello
```

通常、Hono CLI は Hono のインスタンスをエクスポートするエントリーポイントを読み込んで動作します。一方、Void のプロジェクトでは、開発者が明示的にインスタンスを生成したりエントリーポイントを記述したりすることはありません。そこで Hono CLI は、Vite を介して Void の内部で生成された Hono アプリケーションを読み込むことで、これらのコマンドを実行できるようにしています。

### Void から Hono へ

ところで、ここまでは Void のなかで Hono がどのように使われているか、つまり Hono が Void をどのように支えているかという話でしたが、逆方向の影響も存在します。

先日リリースされた Hono v5 では、`hono/handler` という新たなエントリーポイントが追加され、以下のようにハンドラーを定義できるようになりました:

```ts
import { defineHandler } from 'hono/handler'

export const GET = defineHandler((c) => {
  return { message: 'Hello!' }
})
```

見てすぐにわかる通り、Void のコードとそっくりです！

実際、[Hono v5 のリリースノート](https://github.com/honojs/hono/releases/tag/v5.0.0)には「The same shape as Void」というセクションが設けられており、インポート元を変えるだけで Void と Hono のあいだでハンドラーを移植できると説明されています^[バリデーションの書き方は両者で異なります。また、Hono の `defineHandler()` は現時点では実験的な API です。]。この API は当初 `validatedHandler()` という名前で開発されていましたが、途中で `defineHandler()` へと改められ、その際に[ハンドラーが両者のあいだを行き来できるよう、Void とかたちが揃えられました](https://github.com/honojs/hono/pull/5531#issuecomment-6035146214)。

また、Hono v5 の開発時に起票された以下の Issue も興味深いものとなっています:

https://github.com/honojs/hono/issues/5685

この Issue では、Void の `defineHandler.withValidator()` を、開発中の Hono v5 の `defineHandler()` により置き換える実験を通じて、いくつかの課題が報告されています。そのひとつが、`defineHandler()` はオブジェクトを返すと即座に JSON レスポンスへ変換してしまうという点です。Void ではハンドラーの戻り値をページのレンダリングにも利用するため、たとえば `Date` オブジェクトが文字列になってしまうと都合が悪いわけです。

この議論を受けて、[`respondWith()`](https://github.com/honojs/hono/pull/5686) が Hono に追加されました:

```tsx
const loader = defineHandler(() => ({
  createdAt: new Date(),
}))

app.get('/data', loader)

app.get(
  '/page',
  loader.respondWith((c, data) =>
    c.html(<Page createdAt={data.createdAt} />)
  )
)
```

`respondWith()` を利用することで、ハンドラーの戻り値をどのように `Response` に変換するかを外部から指定できるようになります。上の例では、同じ `loader` を `/data` ではそのまま JSON レスポンスとして返し、`/page` では `Date` オブジェクトを保ったまま HTML のレンダリングに渡しています。

このように、Hono を基盤として開発された Void が、今度は Hono 自身の API 設計に影響を与えているという流れも、注目に値します。


## メタフレームワークの新たな構成要素としての Hono

ここまで、Astro や Void のなかで Hono がどのように組み込まれているかを見てきました。「単体で完結するツールでありながら、メタフレームワークを支える基盤としても使われるようになる」という Hono の立ち位置は、ビルドの領域における Vite の役割と似ています。

Vite はそれ自体で完結したビルドツールでありながら、現在では Astro や Nuxt、SvelteKit、TanStack Start など、数多くのメタフレームワークのビルド基盤としても利用されています。もちろん、この記事で紹介した Void もそのひとつです。今日、新たにメタフレームワークを開発しようと考えたとき、ビルドにまつわる諸々の処理を Vite に委ねるというのは、ごく自然な選択肢のひとつでしょう。

一方で、HTTP リクエストに関する処理についてはどうでしょうか。ルーティングやミドルウェアの実行、リクエストやレスポンスの操作など、ウェブアプリケーションのサーバーサイドにおいて必要となる機能の多くは、メタフレームワーク間で共通しています。これらの機能を Hono に委ねることができれば、メタフレームワークの開発者は、それぞれのフレームワークに固有の機能の開発に、より注力できるようになります:

```mermaid
---
config:
  flowchart:
    wrappingWidth: 600
    nodeSpacing: 16
    rankSpacing: 4
---
flowchart TB
  meta("`**メタフレームワーク**
  ルーティング規約・SSR・データ取得・型安全性など`")
  down1@{ shape: text, label: "↓" }
  vite("`**Vite**
  **ビルド基盤**
  開発・変換・バンドル`")
  hono("`**Hono**
  **HTTP 処理基盤**
  ルーター・ミドルウェア`")
  down2@{ shape: text, label: "↓" }
  runtime("`**JavaScript Runtime / Web Standards**
  Node.js / Cloudflare Workers / Bun / Deno`")
  meta ~~~ down1 ~~~ vite & hono ~~~ down2 ~~~ runtime

  style meta fill:#80808040,stroke:none,width:436px,x:-218px
  style vite fill:none,stroke:#8a67d4,width:210px,x:-105px
  style hono fill:none,stroke:#d97b43,width:210px,x:-105px
  style runtime fill:none,stroke:#808080,width:436px,x:-218px
```

このように、メタフレームワークの開発において、ビルドには Vite を、HTTP 処理には Hono を採用する、すなわち、Hono がメタフレームワークを開発する際の新たな構成要素として利用されるような流れが、今後も加速するかもしれません^[なお、Vite と Hono を組み合わせたメタフレームワークは以前から存在しています。たとえば [HonoX](https://github.com/honojs/honox) や [Waku](https://waku.gg/) があり、どちらも Hono のミドルウェアを利用できます。]。

さらに、AI エージェントがコードを書く時代においては、Hono を採用することにもうひとつの利点があると筆者は考えています。冒頭で紹介した yusukebe さんの記事によれば、エージェントに同じアプリケーションを作らせたとき、素の `fetch` ハンドラーで書かせた場合と比べて、Hono を使わせた場合のほうがコード量は 30〜40%、トークン数は 15〜30% 少なくなったそうです。こうした結果が示すように、Hono にはエージェントが簡潔かつ効率的にコードを書けるという強みがあります。Void のように、Hono の `Context` やミドルウェアをそのままユーザーに公開しているフレームワークであれば、エージェントがすでにもつ Hono の知識とあわせて、その強みをフレームワークの上でも活かせるはずです。

同じことはツールについてもいえます。先ほど紹介した `hono routes` が Void のプロジェクトでも動くのは、Void のアプリケーションが最終的にひとつの Hono アプリケーションになるからです。実際、Hono CLI 側で [Void のアプリケーションを読み込むコード](https://github.com/honojs/cli/blob/29c9c5786c96939a296cab555c7e2df6a08fa514/src/utils/vite.ts#L212-L221)はごく短いものです。つまり、Hono を隠さずに基盤として採用したフレームワークは、LLM がもつ Hono の知識やエージェント向けのツールの恩恵を、少ない労力で受けられるのではないでしょうか。


## おわりに

この記事では、Astro と Void を例として、メタフレームワークのなかで Hono が果たしている役割について紹介してきました。Astro ではリクエスト処理を柔軟に組み立てるための選択肢として、Void ではフレームワークそのものの基盤として、とその関わり方は異なりますが、Hono がメタフレームワークの構成要素として活用されているという点は共通しています。Hono が今後、Astro や Void、あるいは新たなフレームワークとの関わりのなかでどのように進化していくのか、非常に楽しみですね！
