from __future__ import annotations

from app.core.text import (
    normalize_question,
    rewrite_markdown_images,
    safe_filename,
    token_overlap,
    tokenize,
)


def test_normalize_question_uses_nfkc_and_drops_punctuation() -> None:
    assert normalize_question(" ＡＢＣ，你好！") == "abc你好"
    assert normalize_question("退款 政策？") == "退款政策"


def test_tokenize_removes_stopwords_and_single_chinese_chars() -> None:
    tokens = tokenize("请问如何申请退款？")
    assert "请问" not in tokens
    assert "如何" not in tokens
    assert "申请" in tokens
    assert "退款" in tokens
    assert all(len(token) > 1 for token in tokens if "一" <= token <= "鿿")


def test_token_overlap_is_measured_against_the_query() -> None:
    assert token_overlap(["退款", "申请"], ["申请", "退款", "流程"]) == 1.0
    assert token_overlap(["退款", "发票"], ["退款"]) == 0.5
    assert token_overlap([], ["退款"]) == 0.0


def test_rewrite_markdown_images_maps_local_assets() -> None:
    markdown = '![退款流程图](images/refund.png "流程图")'
    rewritten = rewrite_markdown_images(
        markdown,
        {"images/refund.png": "/api/v1/documents/doc-1/assets/refund.png"},
    )
    assert rewritten == (
        '![退款流程图](/api/v1/documents/doc-1/assets/refund.png "流程图")'
    )


def test_rewrite_markdown_images_keeps_unknown_targets() -> None:
    markdown = "![外部图片](https://example.com/a.png)"
    assert rewrite_markdown_images(markdown, {}) == markdown


def test_safe_filename_strips_paths_and_special_characters() -> None:
    assert safe_filename("../../报表/2025 年 <最终>.pdf") == "2025_年_最终_.pdf"
    assert safe_filename("..", fallback="document") == "document"
