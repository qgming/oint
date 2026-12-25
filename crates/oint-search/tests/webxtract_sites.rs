//! Comprehensive deterministic test suite for the pure-Rust Webxtract v10 port
//! and unified `oint_search` extraction pipeline across common English and Chinese
//! website patterns.

use oint_search::webxtract::{ExtractOptions, extract};
use oint_search::{FetchFormat, extract_structured_page};

fn opts(url: &str) -> ExtractOptions {
    ExtractOptions {
        rich: true,
        frontmatter: false,
        url: Some(url.to_string()),
    }
}

// ===========================================================================
// English Websites
// ===========================================================================

#[test]
fn en_news_article_extracts_title_author_date_and_strips_chrome() {
    let html = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Quantum Error Correction Reaches New Milestone | Global Science Daily</title>
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="Global Science Daily">
  <meta property="og:title" content="Quantum Error Correction Reaches New Milestone">
  <meta property="og:description" content="Researchers demonstrate logical qubits with exponentially lower error rates across a 105-qubit processor.">
  <meta name="author" content="Sarah Chen">
  <meta property="article:published_time" content="2025-11-18T14:30:00Z">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    "headline": "Quantum Error Correction Reaches New Milestone",
    "datePublished": "2025-11-18T14:30:00Z",
    "author": [{"@type": "Person", "name": "Sarah Chen"}]
  }
  </script>
</head>
<body>
  <header>
    <nav><a href="/">Home</a> <a href="/science">Science</a> <a href="/tech">Tech</a> <a href="/subscribe">Subscribe</a></nav>
  </header>
  <main>
    <article>
      <h1>Quantum Error Correction Reaches New Milestone</h1>
      <div class="byline">By <a href="/author/sarah-chen" rel="author">Sarah Chen</a> · <time datetime="2025-11-18T14:30:00Z">November 18, 2025</time></div>
      <p>Researchers at the Geneva Quantum Institute announced on Tuesday that they have crossed a long-sought threshold in quantum error correction, showing that adding more physical qubits can reliably reduce logical error rates rather than amplify noise.</p>
      <p>In experiments published in the journal Nature Physics, the team scaled a surface-code lattice from distance three to distance seven across a 105-qubit superconducting processor. Each step in lattice size cut the logical error rate by more than half per cycle.</p>
      <p>For decades, engineers worried that the overhead of real-time syndrome decoding would overwhelm fragile superconducting states. By pairing cryogenic control electronics with a low-latency neural decoder running on custom FPGAs, the laboratory maintained coherence for over four milliseconds.</p>
      <p>Independent physicists cautioned that fault-tolerant chemistry simulations still require thousands of logical qubits, yet agreed that crossing below threshold marks an unmistakable turning point for the field.</p>
      <div class="newsletter-signup">Subscribe to our daily science newsletter for breaking stories!</div>
    </article>
    <aside class="related-articles">
      <h3>Related Stories</h3>
      <ul>
        <li><a href="/s/1">Fusion reactor sets plasma record</a></li>
        <li><a href="/s/2">Deep-sea vents reveal ancient microbes</a></li>
      </ul>
    </aside>
  </main>
  <footer>Copyright 2025 Global Science Daily. Privacy Policy. Terms of Use.</footer>
</body>
</html>"#;

    let doc = extract(
        html,
        &opts("https://globalsciencedaily.example/quantum-error-correction"),
    )
    .unwrap();
    assert!(
        doc.is_article,
        "expected news article to be classified as article (conf={})",
        doc.is_article_confidence
    );
    assert_eq!(
        doc.title.as_deref(),
        Some("Quantum Error Correction Reaches New Milestone")
    );
    assert!(
        doc.authors.iter().any(|a| a.contains("Sarah Chen")),
        "authors={:?}",
        doc.authors
    );
    assert_eq!(doc.published_at.as_deref(), Some("2025-11-18"));
    assert_eq!(doc.site, "Global Science Daily");
    assert_eq!(doc.language, "en");
    let md = doc.markdown.as_deref().unwrap_or("");
    assert!(md.contains("Geneva Quantum Institute"), "md={md}");
    assert!(md.contains("low-latency neural decoder"), "md={md}");
    assert!(
        !md.contains("Subscribe to our daily science newsletter"),
        "should strip newsletter CTA"
    );
    assert!(
        !md.contains("Fusion reactor sets plasma record"),
        "should strip related sidebar"
    );
    assert!(!md.contains("Privacy Policy"), "should strip footer");
}

#[test]
fn en_tech_docs_preserves_code_tables_and_callouts() {
    let html = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <title>Async Streams in Rust — Rust Docs</title>
  <meta property="og:site_name" content="Rust Docs">
</head>
<body>
  <nav class="sidebar"><a href="/intro">Intro</a><a href="/async">Async</a><a href="/pin">Pin</a></nav>
  <main>
    <article>
      <h1>Async Streams in Rust</h1>
      <p>Asynchronous streams represent a sequence of values produced over time without blocking operating system threads. Unlike standard iterators, each item is polled asynchronously until the stream yields Ready or completes.</p>
      <h2>Example Implementation</h2>
      <p>The following snippet demonstrates consuming a bounded channel stream cleanly using tokio and checking cancellation tokens between batches.</p>
      <pre><code class="language-rust">use tokio::sync::mpsc;

pub async fn drain(mut rx: mpsc::Receiver&lt;String&gt;) -&gt; usize {
    let mut count = 0;
    while let Some(msg) = rx.recv().await {
        println!("{msg}");
        count += 1;
    }
    count
}</code></pre>
      <h2>Backpressure Comparison</h2>
      <p>Choose the queue strategy that best matches your memory budget and latency goals across worker threads.</p>
      <table>
        <thead>
          <tr><th>Channel</th><th>Memory</th><th>Backpressure</th></tr>
        </thead>
        <tbody>
          <tr><td>mpsc::channel</td><td>Bounded</td><td>Blocks sender</td></tr>
          <tr><td>mpsc::unbounded_channel</td><td>Unbounded</td><td>None</td></tr>
        </tbody>
      </table>
      <div class="admonition warning">
        <p>Unbounded channels can exhaust process memory when producers outpace slow consumers.</p>
      </div>
    </article>
  </main>
</body>
</html>"#;

    let doc = extract(html, &opts("https://docs.rust-lang.example/async-streams")).unwrap();
    let md = doc.markdown.as_deref().unwrap_or("");
    assert_eq!(
        doc.code_blocks.len(),
        1,
        "code_blocks={:?}",
        doc.code_blocks
    );
    assert_eq!(doc.code_blocks[0].language, "rust");
    assert!(doc.code_blocks[0].code.contains("pub async fn drain"));
    assert!(
        md.contains("```rust"),
        "expected fenced rust code block in md:\n{md}"
    );
    assert!(
        md.contains("| Channel | Memory | Backpressure |"),
        "expected GFM table in md:\n{md}"
    );
    assert!(
        md.contains("| mpsc::channel | Bounded | Blocks sender |"),
        "md:\n{md}"
    );
    assert!(md.contains("> [!WARNING]"), "expected callout in md:\n{md}");
}

#[test]
fn en_wikipedia_extracts_equations_and_footnotes() {
    let html = r##"<!DOCTYPE html>
<html lang="en">
<head>
  <title>Shannon entropy - Wikipedia</title>
  <meta property="og:site_name" content="Wikipedia">
</head>
<body>
  <main>
    <article class="mw-parser-output">
      <h1>Shannon entropy</h1>
      <p>In information theory, the entropy of a random variable quantifies the average level of uncertainty or surprise inherent in its possible outcomes.<sup id="cite_ref-1"><a href="#cite_note-1">[1]</a></sup> Claude Shannon introduced the concept in his landmark 1948 paper on communication theory.</p>
      <p>Given a discrete random variable with possible outcomes and probabilities, its entropy is defined as follows:</p>
      <div class="katex-display"><span class="katex"><math><semantics><annotation encoding="application/x-tex">H(X) = -\sum_{i=1}^{n} P(x_i) \log_2 P(x_i)</annotation></semantics></math></span></div>
      <p>When the logarithm uses base two, the resulting unit of information is called the shannon or bit. Higher entropy corresponds to less predictable distributions, reaching a maximum for the uniform distribution over all symbols.</p>
      <ol class="references">
        <li id="cite_note-1">Shannon, Claude E. (July 1948). "A Mathematical Theory of Communication". Bell System Technical Journal.</li>
      </ol>
    </article>
  </main>
</body>
</html>"##;

    let doc = extract(
        html,
        &opts("https://en.wikipedia.org/wiki/Entropy_(information_theory)"),
    )
    .unwrap();
    let md = doc.markdown.as_deref().unwrap_or("");
    assert!(
        !doc.equations.is_empty(),
        "expected extracted LaTeX equation"
    );
    assert!(doc.equations[0].latex.contains(r"H(X) = -\sum"));
    assert!(
        md.contains("$$"),
        "expected display math delimiter in md:\n{md}"
    );
    assert_eq!(doc.footnotes.len(), 1, "footnotes={:?}", doc.footnotes);
    assert!(md.contains("[^1]"), "expected footnote ref in md:\n{md}");
    assert!(
        md.contains("[^1]: Shannon, Claude E."),
        "expected footnote def in md:\n{md}"
    );
}

#[test]
fn en_hacker_news_discussion_renders_thread_hierarchy() {
    let html = r#"<!DOCTYPE html>
<html lang="en">
<head><title>Show HN: Pure Rust ML Extractor | Hacker News</title></head>
<body>
  <table class="fatitem">
    <tr><td class="title"><span class="titleline"><a href="https://example.org/rust-ml">Show HN: Pure Rust ML Extractor</a></span></td></tr>
    <tr><td><div class="toptext">We ported a 10-forest GBDT HTML extractor into pure Rust with zero runtime dependencies and sub-millisecond inference.</div></td></tr>
  </table>
  <table class="comment-tree">
    <tr class="athing comtr">
      <td class="ind" indent="0"><img src="s.gif" width="0"></td>
      <td class="default">
        <span class="comhead"><a class="hnuser">alice_dev</a> <span class="age">2 hours ago</span></span>
        <div class="comment"><span class="commtext">Impressive latency! How does it handle CJK punctuation and fullwidth characters?</span></div>
      </td>
    </tr>
    <tr class="athing comtr">
      <td class="ind" indent="1"><img src="s.gif" width="40"></td>
      <td class="default">
        <span class="comhead"><a class="hnuser">bob_author</a> <span class="age">1 hour ago</span></span>
        <div class="comment"><span class="commtext">It normalizes fullwidth ASCII and counts CJK characters individually so Chinese and Japanese articles score accurately.</span></div>
      </td>
    </tr>
  </table>
</body>
</html>"#;

    let doc = extract(html, &opts("https://news.ycombinator.com/item?id=42000001")).unwrap();
    assert_eq!(doc.extractor_type, "discussion");
    let md = doc.markdown.as_deref().unwrap_or("");
    assert!(md.contains("Show HN: Pure Rust ML Extractor"), "md={md}");
    assert!(md.contains("**alice_dev**"), "md={md}");
    assert!(
        md.contains("> **bob_author**"),
        "expected nested quote for child comment:\n{md}"
    );
}

#[test]
fn en_github_issue_discussion_renders_comments_and_code() {
    let html = r#"<!DOCTYPE html>
<html lang="en">
<head><title>Add redirect SSRF checks · Issue #42 · oint/oint</title></head>
<body>
  <main>
    <h1 class="gh-header-title"><span class="js-issue-title">Add redirect SSRF checks</span></h1>
    <div class="timeline-comment">
      <a class="author">octocat</a>
      <relative-time datetime="2026-01-10T08:00:00Z">Jan 10, 2026</relative-time>
      <div class="comment-body markdown-body">
        <p>When fetching public URLs we should follow up to 5 redirects while re-checking every target IP.</p>
      </div>
    </div>
    <div class="timeline-comment">
      <a class="author">maintainer</a>
      <relative-time datetime="2026-01-10T10:15:00Z">Jan 10, 2026</relative-time>
      <div class="comment-body markdown-body">
        <p>Implemented with DNS pinning on every hop:</p>
        <pre><code class="language-rust">current_url = validate_public_url(next_url.as_str())?;</code></pre>
      </div>
    </div>
  </main>
</body>
</html>"#;

    let doc = extract(html, &opts("https://github.com/oint/oint/issues/42")).unwrap();
    assert_eq!(doc.extractor_type, "discussion");
    let md = doc.markdown.as_deref().unwrap_or("");
    assert!(md.contains("### octocat"), "md={md}");
    assert!(md.contains("### maintainer"), "md={md}");
    assert!(md.contains("validate_public_url"), "md={md}");
}

#[test]
fn en_ecommerce_storefront_is_not_classified_as_article() {
    let html = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <title>Wireless Noise Cancelling Headphones — ShopMart</title>
  <meta property="og:type" content="product">
  <meta property="og:site_name" content="ShopMart">
</head>
<body>
  <header><nav><a href="/deals">Deals</a> <a href="/cart">Cart (0)</a> <a href="/account">Sign In</a></nav></header>
  <main>
    <h1>Studio Pro Wireless Headphones</h1>
    <div class="price">$299.99</div>
    <button>Add to Cart</button>
    <button>Buy Now</button>
    <ul class="specs">
      <li><a href="/spec/battery">40 hour battery life</a></li>
      <li><a href="/spec/anc">Active Noise Cancellation</a></li>
      <li><a href="/spec/usb">USB-C fast charging</a></li>
    </ul>
    <div class="related-products">
      <a href="/p/1">Earbuds $129</a>
      <a href="/p/2">Speaker $199</a>
      <a href="/p/3">Charger $29</a>
      <a href="/p/4">Case $19</a>
    </div>
  </main>
  <footer>© 2026 ShopMart Inc.</footer>
</body>
</html>"#;

    let doc = extract(html, &opts("https://shopmart.example/products/headphones")).unwrap();
    assert!(
        !doc.is_article,
        "storefront product page must not be classified as article"
    );
}

// ===========================================================================
// Chinese Websites (中文常用网站模式)
// ===========================================================================

#[test]
fn zh_wechat_mp_article_restores_ct_date_anti_fouc_and_lazy_images() {
    let html = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>深入理解 Rust 异步运行时调度原理</title>
  <meta property="og:title" content="深入理解 Rust 异步运行时调度原理">
  <meta property="og:site_name" content="微信公众平台">
  <meta name="author" content="系统架构观察">
  <script>
    var ct = "1741564800";
    var nickname = "系统架构观察";
  </script>
</head>
<body>
  <div id="img-content" class="rich_media_wrp">
    <h1 id="activity-name" class="rich_media_title">深入理解 Rust 异步运行时调度原理</h1>
    <div id="meta_content" class="rich_media_meta_list">
      <span id="js_name">系统架构观察</span>
      <em id="publish_time">2025年3月10日</em>
    </div>
    <div class="rich_media_content" id="js_content" style="visibility: hidden;">
      <p>在构建高并发网络服务时，理解 Rust 异步执行器的任务唤醒与工作窃取调度机制至关重要。与传统线程池不同，无栈协程将每个异步任务编译为紧凑的状态机，从而能够在单机上轻松承载数十万并发连接。</p>
      <p>当一个 Future 返回 Pending 时，底层的 Reactor 会将对应的 Waker 注册到操作系统的 epoll 或 IOCP 事件循环中。一旦套接字就绪，事件循环便会触发唤醒，将任务重新推入本地 LIFO 槽位或全局运行队列。</p>
      <p>为了避免热点线程饥饿，现代运行时普遍采用双端工作窃取队列。当某个工作线程的本地队列为空时，它会随机挑选其他线程并窃取一半的待执行任务，同时周期性地轮询全局队列以保证公平性。</p>
      <p><img data-src="https://mmbiz.qpic.cn/mmbiz_png/example_scheduler_diagram/640" alt="调度器架构图"></p>
      <p>实际压测表明，合理控制单个任务在两次 await 之间的计算耗时，可以显著降低尾延迟并提升整体吞吐量。</p>
    </div>
  </div>
</body>
</html>"#;

    let doc = extract(
        html,
        &opts("https://mp.weixin.qq.com/s/rust-async-scheduler"),
    )
    .unwrap();
    assert!(
        doc.is_article,
        "WeChat article should be recognized as article"
    );
    assert_eq!(
        doc.title.as_deref(),
        Some("深入理解 Rust 异步运行时调度原理")
    );
    assert_eq!(doc.published_at.as_deref(), Some("2025-03-10"));
    assert!(doc.word_count >= 150, "word_count={}", doc.word_count);
    let md = doc.markdown.as_deref().unwrap_or("");
    assert!(
        md.contains("工作窃取调度机制"),
        "anti-FOUC hidden js_content must be extracted:\n{md}"
    );
    assert!(
        md.contains("https://mmbiz.qpic.cn/mmbiz_png/example_scheduler_diagram/640"),
        "WeChat data-src image must be resolved:\n{md}"
    );
}

#[test]
fn zh_tech_media_36kr_sspai_trims_chinese_boilerplate() {
    let html = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>2026 年本地 AI 编程助手评测：性能、隐私与工程落地 - 少数派</title>
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="少数派">
  <meta property="og:title" content="2026 年本地 AI 编程助手评测：性能、隐私与工程落地">
  <meta name="author" content="林墨">
  <meta property="article:published_time" content="2026-02-20T09:00:00+08:00">
</head>
<body>
  <header><nav><a href="/">首页</a><a href="/matrix">Matrix</a><a href="/prime">会员</a></nav></header>
  <main>
    <article class="article-content">
      <h1>2026 年本地 AI 编程助手评测：性能、隐私与工程落地</h1>
      <div class="meta">作者：林墨 · 发布于 2026年2月20日</div>
      <p>过去一年里，端侧代码理解与本地代码索引工具经历了显著演进。越来越多研发团队开始关注在不上传私有代码库的前提下，如何为开发者提供接近云端大模型体验的辅助编程能力。</p>
      <p>我们在三套真实的多语言仓库上对比了五款主流本地助手，重点评估了首次索引耗时、跨文件调用链追踪准确度，以及在大型 TypeScript 与 Rust 混合项目中的上下文 Token 消耗。</p>
      <p>测试结果显示，结合 Tree-sitter 语法树索引与轻量级机器学习网页提取引擎的工具链，不仅能把平均响应延迟控制在百毫秒级别，还能大幅减少不必要的全文件读取与重复检索。</p>
      <p>对于注重数据合规的企业团队来说，把检索、解析与执行全部留在本地原生二进制中，正在成为兼具安全性与效率的务实选择。</p>
      <p>责任编辑：王小明</p>
      <p>【免责声明】本文仅代表作者个人观点，不构成任何投资或采购建议。</p>
      <p>相关推荐</p>
      <ul class="related-list">
        <li><a href="/post/101">如何配置高效的终端工作流</a></li>
        <li><a href="/post/102">Rust 桌面应用性能优化实践</a></li>
      </ul>
    </article>
  </main>
  <footer>© 2026 少数派 sspai.com 版权所有</footer>
</body>
</html>"#;

    let doc = extract(html, &opts("https://sspai.com/post/99881")).unwrap();
    assert!(doc.is_article);
    assert_eq!(doc.published_at.as_deref(), Some("2026-02-20"));
    assert_eq!(doc.site, "少数派");
    let body = doc.body_text.as_deref().unwrap_or("");
    assert!(body.contains("Tree-sitter 语法树索引"), "body={body}");
    assert!(
        !body.contains("责任编辑：王小明"),
        "should trim Chinese editor credit:\n{body}"
    );
    assert!(
        !body.contains("免责声明"),
        "should trim Chinese disclaimer:\n{body}"
    );
    assert!(
        !body.contains("如何配置高效的终端工作流"),
        "should trim related recommendations:\n{body}"
    );
}

#[test]
fn zh_official_news_portal_excludes_effective_date_and_trims_print_controls() {
    let html = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>关于推进开源基础软件高质量发展的指导意见_国务院部门文件_中国政府网</title>
  <meta property="og:site_name" content="中国政府网">
</head>
<body>
  <header><nav><a href="/">首页</a><a href="/zhengce">政策</a><a href="/xinwen">新闻</a></nav></header>
  <main>
    <div class="article-content">
      <h1>关于推进开源基础软件高质量发展的指导意见</h1>
      <ul>
        <li>发布日期：2026年01月15日</li>
        <li>信息来源：工业和信息化部</li>
      </ul>
      <p>为深入贯彻落实创新驱动发展战略，加快培育具有国际竞争力的开源基础软件生态体系，提升产业链供应链韧性与安全水平，现提出以下指导意见。本办法自2026年06月01日起施行。</p>
      <p>一、强化核心技术攻关。鼓励高校、科研院所与骨干企业围绕编译器、数据库、操作系统内核及高性能推理引擎开展协同研发，建立开放透明的社区治理机制与长期维护体系。</p>
      <p>二、完善开源合规与安全保障。推动建立软件物料清单（SBOM）国家标准，支持自动化漏洞扫描与供应链溯源工具的普及应用，切实保护开源贡献者的合法知识产权。</p>
      <p>三、加强复合型人才培养。支持高等院校开设开源软件工程实践课程，鼓励企业在招聘与职称评定中认可高质量开源社区贡献。</p>
      <p>打印本页 关闭窗口</p>
      <p>责编：李华</p>
    </div>
  </main>
  <div class="copyright">版权所有：中国政府网</div>
</body>
</html>"#;

    let doc = extract(
        html,
        &opts("https://www.gov.cn/zhengce/2026-01/15/content_123456.htm"),
    )
    .unwrap();
    assert!(doc.is_article);
    // Must pick 2026-01-15 (发布日期) and NOT 2026-06-01 (自...起施行 effective date)
    assert_eq!(
        doc.published_at.as_deref(),
        Some("2026-01-15"),
        "should pick publish date, not effective date"
    );
    let body = doc.body_text.as_deref().unwrap_or("");
    assert!(body.contains("强化核心技术攻关"), "body={body}");
    assert!(body.contains("软件物料清单"), "body={body}");
    assert!(
        !body.contains("打印本页"),
        "should trim 打印本页 关闭窗口:\n{body}"
    );
    assert!(!body.contains("责编：李华"), "should trim 责编:\n{body}");
    assert!(
        !body.contains("发布日期：2026年01月15日"),
        "should trim meta <li> header:\n{body}"
    );
}

#[test]
fn zh_ruanyifeng_tech_blog_extracts_code_and_prose() {
    let html = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>WebAssembly 组件模型入门教程 - 阮一峰的网络日志</title>
  <meta property="og:site_name" content="阮一峰的网络日志">
  <meta name="author" content="阮一峰">
</head>
<body>
  <div id="header"><a href="/">阮一峰的网络日志</a></div>
  <article class="hentry">
    <h1 class="entry-title">WebAssembly 组件模型入门教程</h1>
    <div class="asset-meta">作者： <a href="/about">阮一峰</a> 日期： <abbr class="published" title="2025-09-12">2025年9月12日</abbr></div>
    <div class="entry-content">
      <p>WebAssembly（简称 Wasm）最初被设计为浏览器内的低级字节码格式，只支持整数和浮点数等基本数值类型。如果你想在宿主环境和模块之间传递字符串或结构体，必须手动操作线性内存。</p>
      <p>为了解决跨语言互操作难题，社区提出了组件模型（Component Model）与 WIT 接口描述语言。开发者只需定义一次接口文件，即可用 Rust、Go、Python 或 JavaScript 编写组件并无缝组合。</p>
      <pre><code class="language-wit">package example:greeter@0.1.0;

interface greet {
    hello: func(name: string) -&gt; string;
}</code></pre>
      <p>随着主流运行时陆续完成 WASI Preview 2 的标准化支持，组件模型正在成为云原生插件系统与跨平台桌面扩展的新一代基础设施。</p>
    </div>
  </article>
  <div id="comments" class="comments">
    <p>网友评论：写得很清楚，收藏了！</p>
  </div>
</body>
</html>"#;

    let doc = extract(
        html,
        &opts("https://www.ruanyifeng.com/blog/2025/09/wasm-component-model.html"),
    )
    .unwrap();
    assert!(doc.is_article);
    assert_eq!(doc.published_at.as_deref(), Some("2025-09-12"));
    assert!(
        doc.authors.iter().any(|a| a.contains("阮一峰")),
        "authors={:?}",
        doc.authors
    );
    let md = doc.markdown.as_deref().unwrap_or("");
    assert!(md.contains("WIT 接口描述语言"), "md={md}");
    assert!(
        md.contains("package example:greeter@0.1.0;"),
        "code block should be preserved:\n{md}"
    );
    assert!(
        !md.contains("网友评论"),
        "comments should be excluded:\n{md}"
    );
}

#[test]
fn zh_portal_homepage_is_not_classified_as_article() {
    let html = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>综合资讯门户首页</title>
</head>
<body>
  <nav><a href="/news">新闻</a><a href="/finance">财经</a><a href="/tech">科技</a><a href="/sports">体育</a></nav>
  <main>
    <ul>
      <li><a href="/a/1">今日热点新闻头条一</a></li>
      <li><a href="/a/2">科技行业最新融资动态汇总</a></li>
      <li><a href="/a/3">国际金融市场收盘播报</a></li>
      <li><a href="/a/4">新能源汽车销量排行榜发布</a></li>
      <li><a href="/a/5">人工智能大会议程正式公布</a></li>
      <li><a href="/a/6">周末天气预报与出行指南</a></li>
    </ul>
  </main>
  <footer>京ICP备12345678号 联系我们 关于本站</footer>
</body>
</html>"#;

    let doc = extract(html, &opts("https://portal.example.cn/")).unwrap();
    assert!(
        !doc.is_article,
        "link-only Chinese portal homepage must not be classified as article"
    );
}

#[test]
fn unified_extract_structured_page_supports_markdown_text_and_frontmatter() {
    let html = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <title>统一网页读取测试</title>
  <meta property="og:site_name" content="Oint 技术博客">
  <meta name="author" content="张伟">
  <meta property="article:published_time" content="2026-03-01">
</head>
<body>
  <article>
    <h1>统一网页读取测试</h1>
    <p>第一段正文说明 Oint 已将纯 Rust 移植版 Webxtract 与内置网页读取工具深度融合，支持一键输出干净的 Markdown 和结构化元数据。</p>
    <p>第二段正文补充了表格与代码块支持，让大语言模型在阅读技术文档、新闻资讯和中文社区文章时显著减少无关噪音与 Token 消耗。</p>
    <pre><code class="language-python">def greet(name: str) -&gt; str:
    return f"Hello, {name}!"</code></pre>
  </article>
</body>
</html>"#;

    let md_fm = extract_structured_page(
        html,
        Some("https://blog.oint.example/unified-fetch"),
        FetchFormat::Markdown,
        true,
    );
    assert!(
        md_fm.content.starts_with("---\n"),
        "expected YAML frontmatter:\n{}",
        md_fm.content
    );
    assert!(
        md_fm.content.contains("title: 统一网页读取测试"),
        "content:\n{}",
        md_fm.content
    );
    assert!(
        md_fm.content.contains("```python"),
        "content:\n{}",
        md_fm.content
    );
    assert_eq!(md_fm.published_at.as_deref(), Some("2026-03-01"));
    assert_eq!(md_fm.site.as_deref(), Some("Oint 技术博客"));

    let plain = extract_structured_page(
        html,
        Some("https://blog.oint.example/unified-fetch"),
        FetchFormat::Text,
        false,
    );
    assert!(!plain.content.starts_with("---\n"));
    assert!(!plain.content.contains("```python"));
    assert!(plain.content.contains("纯 Rust 移植版 Webxtract"));
}
