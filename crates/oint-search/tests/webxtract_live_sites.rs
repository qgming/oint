//! Live network integration & benchmark test suite for unified `oint_search::fetch_page`
//! powered by the pure-Rust Webxtract v10 engine across common English and Chinese websites.
//!
//! Marked `#[ignore]` so default `cargo test` remains fast and fully offline.
//! Run with:
//!   cargo test -p oint-search --test webxtract_live_sites -- --ignored --nocapture
//!
use oint_search::{FetchFormat, FetchOptions, fetch_page};
use std::time::Instant;

struct LiveSiteCase {
    id: &'static str,
    lang: &'static str,
    url: &'static str,
    expect_article: Option<bool>,
    min_chars: usize,
    must_contain: &'static [&'static str],
}

const LIVE_SITES: &[LiveSiteCase] = &[
    // --- English common websites ---
    LiveSiteCase {
        id: "en_rust_blog",
        lang: "en",
        url: "https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/",
        expect_article: Some(true),
        min_chars: 1000,
        must_contain: &["Rust", "1.85"],
    },
    LiveSiteCase {
        id: "en_rust_1_100",
        lang: "en",
        url: "https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/",
        expect_article: Some(true),
        min_chars: 1000,
        must_contain: &["Rust", "1.100"],
    },
    LiveSiteCase {
        id: "en_rust_book",
        lang: "en",
        url: "https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html",
        expect_article: Some(true),
        min_chars: 2000,
        must_contain: &["Ownership", "String"],
    },
    LiveSiteCase {
        id: "en_mdn_http",
        lang: "en",
        url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Overview",
        expect_article: Some(true),
        min_chars: 2000,
        must_contain: &["HTTP"],
    },
    LiveSiteCase {
        id: "en_github_issue",
        lang: "en",
        url: "https://github.com/BurntSushi/ripgrep/issues/1",
        expect_article: None,
        min_chars: 300,
        must_contain: &["ripgrep"],
    },
    LiveSiteCase {
        id: "en_paul_graham",
        lang: "en",
        url: "https://paulgraham.com/read.html",
        expect_article: Some(true),
        min_chars: 800,
        must_contain: &["read"],
    },
    LiveSiteCase {
        id: "en_python_docs",
        lang: "en",
        url: "https://docs.python.org/3/tutorial/introduction.html",
        expect_article: Some(true),
        min_chars: 2000,
        must_contain: &["Python"],
    },
    LiveSiteCase {
        id: "en_go_blog",
        lang: "en",
        url: "https://go.dev/blog/go1.24",
        expect_article: Some(true),
        min_chars: 1000,
        must_contain: &["Go"],
    },
    LiveSiteCase {
        id: "en_martin_fowler",
        lang: "en",
        url: "https://martinfowler.com/articles/microservices.html",
        expect_article: Some(true),
        min_chars: 3000,
        must_contain: &["microservices"],
    },
    LiveSiteCase {
        id: "en_sqlite_docs",
        lang: "en",
        url: "https://sqlite.org/whentouse.html",
        expect_article: Some(true),
        min_chars: 1500,
        must_contain: &["SQLite"],
    },
    LiveSiteCase {
        id: "en_ms_devblogs",
        lang: "en",
        url: "https://devblogs.microsoft.com/typescript/announcing-typescript-5-8/",
        expect_article: Some(true),
        min_chars: 1500,
        must_contain: &["TypeScript"],
    },
    LiveSiteCase {
        id: "en_wikipedia_rust",
        lang: "en",
        url: "https://en.wikipedia.org/wiki/Rust_(programming_language)",
        expect_article: None,
        min_chars: 3000,
        must_contain: &["Rust"],
    },
    LiveSiteCase {
        id: "en_whatwg_html",
        lang: "en",
        url: "https://html.spec.whatwg.org/multipage/introduction.html",
        expect_article: None,
        min_chars: 1500,
        must_contain: &["HTML"],
    },
    LiveSiteCase {
        id: "en_rfc_9110",
        lang: "en",
        url: "https://www.rfc-editor.org/rfc/rfc9110.html",
        expect_article: None,
        min_chars: 3000,
        must_contain: &["HTTP"],
    },
    LiveSiteCase {
        id: "en_cloudflare_dns",
        lang: "en",
        url: "https://www.cloudflare.com/learning/dns/what-is-dns/",
        expect_article: Some(true),
        min_chars: 1000,
        must_contain: &["DNS"],
    },
    LiveSiteCase {
        id: "en_stackoverflow_rust",
        lang: "en",
        url: "https://stackoverflow.com/questions/42917566/what-is-this-question-mark-operator-about",
        expect_article: None,
        min_chars: 500,
        must_contain: &["Rust"],
    },
    // --- Chinese common websites ---
    LiveSiteCase {
        id: "zh_36kr_2026_wise",
        lang: "zh",
        url: "https://m.36kr.com/p/4094505292431875",
        expect_article: Some(true),
        min_chars: 500,
        must_contain: &["36氪", "2026"],
    },
    LiveSiteCase {
        id: "zh_ruanyifeng",
        lang: "zh",
        url: "https://www.ruanyifeng.com/blog/2019/03/grid-layout-tutorial.html",
        expect_article: Some(true),
        min_chars: 1500,
        must_contain: &["Grid"],
    },
    LiveSiteCase {
        id: "zh_liaoxuefeng",
        lang: "zh",
        url: "https://liaoxuefeng.com/books/python/introduction/index.html",
        expect_article: Some(true),
        min_chars: 500,
        must_contain: &["Python"],
    },
    LiveSiteCase {
        id: "zh_runoob",
        lang: "zh",
        url: "https://www.runoob.com/rust/rust-tutorial.html",
        expect_article: Some(true),
        min_chars: 400,
        must_contain: &["Rust"],
    },
    LiveSiteCase {
        id: "zh_solidot",
        lang: "zh",
        url: "https://www.solidot.org/story?sid=80000",
        expect_article: None,
        min_chars: 120,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_ithome",
        lang: "zh",
        url: "https://www.ithome.com/0/823/017.htm",
        expect_article: Some(true),
        min_chars: 200,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_ifanr",
        lang: "zh",
        url: "https://www.ifanr.com/1702586",
        expect_article: Some(true),
        min_chars: 400,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_gcores",
        lang: "zh",
        url: "https://www.gcores.com/articles/223690",
        expect_article: Some(true),
        min_chars: 400,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_segmentfault",
        lang: "zh",
        url: "https://segmentfault.com/a/1190000047906955",
        expect_article: Some(true),
        min_chars: 400,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_gov_cn",
        lang: "zh",
        url: "https://www.gov.cn/yaowen/liebiao/202612/content_7089547.htm",
        expect_article: Some(true),
        min_chars: 200,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_xinhua",
        lang: "zh",
        url: "https://www.news.cn/politics/20261225/6b42a672d660427197861624ae06719a/c.html",
        expect_article: Some(true),
        min_chars: 200,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_chinanews",
        lang: "zh",
        url: "https://www.chinanews.com.cn/gn/2026/12-25/10754526.shtml",
        expect_article: Some(true),
        min_chars: 200,
        must_contain: &[],
    },
    LiveSiteCase {
        id: "zh_thepaper",
        lang: "zh",
        url: "https://www.thepaper.cn/newsDetail_forward_34616336",
        expect_article: Some(true),
        min_chars: 400,
        must_contain: &["AI"],
    },
    LiveSiteCase {
        id: "zh_csdn_rust",
        lang: "zh",
        url: "https://blog.csdn.net/chenlong_cxy/article/details/133696735",
        expect_article: Some(true),
        min_chars: 600,
        must_contain: &["Rust"],
    },
    LiveSiteCase {
        id: "zh_wikipedia_ai",
        lang: "zh",
        url: "https://zh.wikipedia.org/zh-hans/%E4%BA%BA%E5%B7%A5%E6%99%BA%E8%83%BD",
        expect_article: None,
        min_chars: 2000,
        must_contain: &["人工智能"],
    },
    LiveSiteCase {
        id: "zh_baidu_baike_rust",
        lang: "zh",
        url: "https://baike.baidu.com/item/Rust%E8%AF%AD%E8%A8%80/9502634",
        expect_article: None,
        min_chars: 800,
        must_contain: &["Rust"],
    },
    LiveSiteCase {
        id: "zh_xinhua_nanjing",
        lang: "zh",
        url: "https://www.news.cn/politics/20261204/4b6d09b7c2064bc98abde4ee5d003a17/c.html",
        expect_article: Some(true),
        min_chars: 500,
        must_contain: &["文物"],
    },
    LiveSiteCase {
        id: "zh_gov_homepage_non_article",
        lang: "zh",
        url: "https://www.gov.cn/",
        expect_article: Some(false),
        min_chars: 50,
        must_contain: &[],
    },
];

fn truncate_display(s: &str, max_chars: usize) -> String {
    let clean = s.replace(['\n', '\r', '\t'], " ");
    let mut out: String = clean.chars().take(max_chars).collect();
    if clean.chars().count() > max_chars {
        out.push('…');
    }
    out
}

#[test]
#[ignore = "live network benchmark across 34 real English and Chinese websites"]
fn live_en_and_zh_websites_unified_fetch_benchmark() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build tokio runtime");
    rt.block_on(run_live_benchmark());
}

async fn run_live_benchmark() {
    println!();
    println!(
        "{:<28} {:<4} {:<7} {:<10} {:<7} {:<7} {:<10} TITLE",
        "SITE", "LANG", "ARTICLE", "TYPE", "PARSEms", "CHARS", "PUBLISHED"
    );
    println!("{}", "-".repeat(110));

    let mut passed = 0usize;
    let mut failed = Vec::<String>::new();
    let mut unavailable = 0usize;
    let mut total_parse_ms = 0u64;

    for case in LIVE_SITES {
        let fetch_opts = FetchOptions {
            timeout: std::time::Duration::from_secs(15),
            max_chars: 50_000,
            format: FetchFormat::Markdown,
            frontmatter: false,
        };

        let start = Instant::now();
        let res = fetch_page(case.url, fetch_opts).await;
        let wall_ms = start.elapsed().as_millis();

        match res {
            Ok(page) => {
                let content_lower = page.content.to_lowercase();
                if content_lower.contains("安全检测")
                    || content_lower.contains("verify you are human")
                    || content_lower.contains("security check")
                {
                    unavailable += 1;
                    println!(
                        "{:<28} {:<4} [BLOCKED] {}",
                        case.id,
                        case.lang,
                        truncate_display(&page.content, 100)
                    );
                    continue;
                }
                total_parse_ms += page.parse_time_ms;

                let mut case_errors = Vec::new();
                if let Some(expected_art) = case.expect_article
                    && page.is_article != expected_art
                {
                    case_errors.push(format!(
                        "is_article={} (expected {})",
                        page.is_article, expected_art
                    ));
                }
                let char_len = page.characters;
                if char_len < case.min_chars {
                    case_errors.push(format!(
                        "content too short: {} chars < min {}",
                        char_len, case.min_chars
                    ));
                }
                for needle in case.must_contain {
                    if !content_lower.contains(&needle.to_lowercase()) {
                        case_errors.push(format!("missing expected text {needle:?}"));
                    }
                }

                let status_tag = if case_errors.is_empty() {
                    passed += 1;
                    "OK"
                } else {
                    failed.push(format!("{}: {}", case.id, case_errors.join("; ")));
                    "FAIL"
                };

                println!(
                    "{:<28} {:<4} {:<7} {:<10} {:<7} {:<7} {:<10} [{}|{}ms] {}",
                    case.id,
                    case.lang,
                    page.is_article,
                    page.extractor_type,
                    page.parse_time_ms,
                    char_len,
                    page.published_at.as_deref().unwrap_or("-"),
                    status_tag,
                    wall_ms,
                    truncate_display(&page.title, 42),
                );
                println!("   └─ CONTENT: {}", truncate_display(&page.content, 140));
                if !case_errors.is_empty() {
                    println!("   └─ ERRORS: {}", case_errors.join("; "));
                }
            }
            Err(error) => {
                unavailable += 1;
                println!(
                    "{:<28} {:<4} {:<7} {:<10} {:<7} {:<7} {:<10} [ERR|{}ms] {}",
                    case.id, case.lang, "-", "-", "-", "-", "-", wall_ms, error
                );
            }
        }
    }

    println!("{}", "-".repeat(110));
    let parsed_count = passed + failed.len();
    let avg_ms = total_parse_ms as f64 / parsed_count.max(1) as f64;
    println!(
        "SUMMARY: {}/{} passed | {} content failures | {unavailable} unavailable | avg parse_time_ms = {avg_ms:.1} ms",
        passed,
        LIVE_SITES.len(),
        failed.len()
    );

    assert!(
        parsed_count > 0,
        "No live pages were available for evaluation"
    );
    assert!(
        failed.is_empty(),
        "Live site failures ({}):\n{}",
        failed.len(),
        failed.join("\n")
    );
}
