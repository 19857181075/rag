from __future__ import annotations

from app.core.chunking import DocumentChunker

SAMPLE = """# 产品手册

欢迎使用雨涛知识库。

## 退款政策

退款需要在购买后 7 天内提出申请。超过 7 天将无法受理退款。
审核通过后，款项会在 3 到 5 个工作日内原路退回。

### 特殊商品

定制类商品不支持无理由退款，请在购买前确认规格。

## 发票开具

电子发票可以在订单详情页自助开具，开具后发送到预留邮箱。
如果需要纸质发票，请联系客服登记。
"""


def make_chunker(**overrides) -> DocumentChunker:
    options = {
        "parent_size": 300,
        "parent_overlap": 40,
        "child_size": 120,
        "child_overlap": 20,
        "min_chars": 20,
    }
    options.update(overrides)
    return DocumentChunker(**options)


def test_headings_produce_parents_and_children() -> None:
    result = make_chunker().split(SAMPLE)

    assert result.parents
    assert result.child_count == sum(len(parent.children) for parent in result.parents)
    assert result.total_chars == sum(parent.char_count for parent in result.parents)

    all_children = [child for parent in result.parents for child in parent.children]
    assert any("退款" in child.content for child in all_children)
    assert any("发票" in child.content for child in all_children)


def test_children_carry_the_parent_heading_path() -> None:
    result = make_chunker().split(SAMPLE)

    for parent in result.parents:
        if not parent.heading_path:
            continue
        assert parent.heading_path in parent.content
        for child in parent.children:
            assert parent.heading_path in child.content
            assert child.chunk_index >= 0
            assert child.char_count == len(child.content)


def test_parent_and_child_indices_are_sequential() -> None:
    result = make_chunker().split(SAMPLE)

    assert [parent.section_index for parent in result.parents] == list(
        range(len(result.parents))
    )
    for parent in result.parents:
        assert [child.chunk_index for child in parent.children] == list(
            range(len(parent.children))
        )


def test_oversized_sections_are_split_into_multiple_parents() -> None:
    paragraph = "这是一段需要被切分的说明文字。" * 30
    markdown = f"# 长章节\n\n{paragraph}"

    result = make_chunker(parent_size=200, parent_overlap=20).split(markdown)

    assert len(result.parents) > 1
    assert all(parent.children for parent in result.parents)


def test_markdown_without_headings_gets_a_default_heading() -> None:
    markdown = "第一段内容。\n\n第二段内容，没有标题结构。" * 5

    result = make_chunker().split(markdown)

    assert len(result.parents) >= 1
    assert result.parents[0].heading == "正文"


def test_empty_markdown_returns_no_chunks() -> None:
    result = make_chunker().split("   \n\n  ")
    assert result.parents == []
    assert result.child_count == 0
    assert result.total_chars == 0
