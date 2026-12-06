from backend.ai import AIService, rank_source_units, source_units
from backend.config import Settings
from backend.schemas import (
    CardBatch,
    ConceptMap,
    GroundedAnswer,
    QuizBatch,
    ReviewerBatch,
    SearchBrief,
)


def test_context_ranking_prefers_specific_evidence_and_drops_document_noise():
    units = source_units(
        [
            {
                "id": "lesson",
                "name": "Networking.pdf",
                "chunks": [
                    {
                        "page": 1,
                        "text": "Copyright 2024 Example Press\nTable of Contents\n",
                    },
                    {
                        "page": 2,
                        "text": "A cache stores recent results. Reusing a cache avoids repeated disk lookups because the value is already in memory.",
                    },
                    {
                        "page": 3,
                        "text": "Cache size determines how many recent results remain available.",
                    },
                ],
            }
        ]
    )

    selected = rank_source_units(units, "cache repeated lookups", max_per_source=2)

    assert len(selected) == 2
    assert "Copyright" not in " ".join(unit["text"] for unit in selected)
    assert "because the value is already in memory" in selected[0]["text"]
    assert all(unit["source_id"] == "lesson" and "page" in unit for unit in selected)


class PromptCaptureGateway:
    values = {
        "GroundedAnswer": {
            "answer": "A cache stores recent results to avoid repeated disk lookups.",
            "source_ids": ["lesson"],
            "citations": [
                {
                    "source_id": "lesson",
                    "page": 1,
                    "section": None,
                    "quote": "A cache stores recent results.",
                }
            ],
        },
        "ReviewerBatch": {
            "title": "Cache reviewer",
            "overview": "A cache keeps recent results available for reuse.",
            "sections": [
                {
                    "heading": "Cache mechanism",
                    "content": "It avoids repeated disk lookups because the value is already in memory.",
                }
            ],
            "practice_questions": [],
            "warnings": [],
        },
        "CardBatch": {
            "cards": [
                {
                    "question": "Why can a cache reduce repeated disk lookups?",
                    "answer": "The recent result is already available in memory.",
                    "source_ids": ["lesson"],
                    "concept": "Cache reuse",
                }
            ]
        },
        "QuizBatch": {
            "questions": [
                {
                    "question": "Why can a cache reduce repeated disk lookups?",
                    "options": [
                        "The result is already in memory.",
                        "It deletes the original result.",
                        "It increases disk latency.",
                        "It disables memory access.",
                    ],
                    "correct": 0,
                    "explanation": "The source says a cache reuses a recent result already in memory.",
                    "source_ids": ["lesson"],
                    "concept": "Cache reuse",
                }
            ]
        },
        "ConceptMap": {
            "nodes": [
                {
                    "id": "cache",
                    "label": "Cache reuse",
                    "source_ids": ["lesson"],
                }
            ],
            "edges": [],
        },
        "SearchBrief": {
            "title": "Caching",
            "overview": "The paper reports that caching reuses recent results to avoid repeated disk lookups.",
            "overview_evidence_ids": ["paper-1"],
            "sections": [
                {
                    "heading": "Reported mechanism",
                    "points": [
                        {
                            "text": "The study describes keeping recent results in memory to reduce repeated disk lookups.",
                            "evidence_ids": ["paper-1"],
                        }
                    ],
                }
            ],
            "key_terms": ["cache"],
            "further_reading": ["Caching study"],
        },
    }

    def __init__(self):
        self.calls = []

    def complete(self, schema, system, prompt, validate=None, max_tokens=None):
        value = schema.model_validate(self.values[schema.__name__]).model_dump()
        if validate:
            validate(value)
        value["_ai"] = {"provider": "test"}
        self.calls.append((schema.__name__, system, prompt, max_tokens))
        return value


def test_all_ai_feature_prompts_require_specific_source_grounded_content():
    service = AIService(Settings(_env_file=None))
    gateway = PromptCaptureGateway()
    service.gateway = gateway
    sources = [
        {
            "id": "lesson",
            "name": "Caching.pdf",
            "chunks": [
                {
                    "page": 1,
                    "text": "A cache stores recent results. Reusing a cache avoids repeated disk lookups because the value is already in memory.",
                }
            ],
        }
    ]

    service.answer({}, sources, "Why does a cache help repeated lookups?", [])
    service.reviewer({"style": "detailed"}, sources)
    service.generate(
        {"kind": "flashcards", "count": 1, "topic": "cache", "difficulty": "medium"},
        sources,
    )
    service.generate(
        {"kind": "quiz", "count": 1, "topic": "cache", "difficulty": "medium"},
        sources,
    )
    service.generate(
        {"kind": "mindmap", "count": 1, "topic": "cache", "difficulty": "medium"},
        sources,
    )
    service.topic_brief(
        "cache",
        [
            {
                "id": "paper-1",
                "source": "crossref",
                "title": "Caching study",
                "abstract": "The study describes keeping recent results in memory to reduce repeated disk lookups.",
            }
        ],
    )

    prompts = {name: (system, prompt) for name, system, prompt, _ in gateway.calls}
    assert set(prompts) == {
        "GroundedAnswer",
        "ReviewerBatch",
        "CardBatch",
        "QuizBatch",
        "ConceptMap",
        "SearchBrief",
    }
    assert all("Avoid vague filler" in system for system, _ in prompts.values())
    assert "CURRENT STUDENT QUESTION" in prompts["GroundedAnswer"][1]
    assert "exam-ready guide" in prompts["ReviewerBatch"][1]
    assert "one precise term" in prompts["CardBatch"][1]
    assert "all four options plausible" in prompts["QuizBatch"][1]
    assert "source-specific concepts" in prompts["ConceptMap"][1]
    assert "only the supplied retrieved papers" in prompts["SearchBrief"][0]
    assert '"id": "paper-1"' in prompts["SearchBrief"][1]

