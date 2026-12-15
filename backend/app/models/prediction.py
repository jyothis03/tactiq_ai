from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field


class EvidenceItem(BaseModel):
    tool_name: str = Field(description="Name of the read-only database tool that produced this fact")
    summary: str = Field(description="Concise factual evidence retrieved from the ingested data")
    as_of: str = Field(description="Timestamp or freshness reference for this evidence")


class PreMatchReport(BaseModel):
    predicted_outcome: Literal["HOME_WIN", "DRAW", "AWAY_WIN"]
    scoreline_lean: str = Field(description="Concise likely scoreline lean, e.g. '2-1' or '1-1'")
    qualitative_confidence: Literal["LOW", "MEDIUM", "HIGH"]
    confidence_rationale: str = Field(
        description="Plain-English reason for qualitative confidence without inventing numeric percentages"
    )
    tactical_reasoning: str = Field(
        description="Pre-match tactical analysis grounded strictly in retrieved standings, form, splits, H2H, and optional stats"
    )
    key_factors: list[str] = Field(
        description="3-5 concise bullet points summarizing decisive match dynamics"
    )
    supporting_evidence: list[EvidenceItem] = Field(
        description="Direct references to the Postgres tool outputs used for this prediction"
    )
    caveats_and_gaps: list[str] = Field(
        description="Explicit list of missing or unverified evidence (e.g., player injury/suspension status could not be verified)"
    )


class PostMatchReport(BaseModel):
    headline: str = Field(description="Concise headline summarizing how the match unfolded")
    match_story: str = Field(
        description="3-5 sentence post-match analysis grounded strictly in box-score stats, key events, formations, and league context"
    )
    turning_points: list[str] = Field(
        description="2-4 decisive moments citing exact minutes, scorers, cards, or substitutions from key_events"
    )
    tactical_takeaways: list[str] = Field(
        description="3-4 concise tactical takeaways comparing territorial dominance, shot volume, finishing, and discipline"
    )
    pre_match_comparison: str = Field(
        description="Brief note comparing actual match outcome against any saved pre-match outlook, or stating none was saved"
    )
    supporting_evidence: list[EvidenceItem] = Field(
        description="Direct references to the Postgres tool outputs used for this post-match review"
    )
    caveats_and_gaps: list[str] = Field(
        description="Explicit list of data not covered in the box-score feed (e.g., per-match xG)"
    )
