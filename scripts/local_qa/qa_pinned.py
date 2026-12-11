"""Pin local QA cards whose issue carries the pilot onboarding label."""

from collections.abc import Iterable, Mapping
from typing import Any

PINNED_LABEL = "pilot-onboarding"


def is_pinned(labels: Iterable[str]) -> bool:
    """Return whether an issue's label names include the pinning label."""
    return PINNED_LABEL in labels


def order_cards(cards: Iterable[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    """Put pinned cards first, each group in queue order, and leave the cards untouched."""
    ordered = list(cards)
    for card in ordered:
        if not isinstance(card.get("pinned", False), bool):
            raise ValueError(f"pinned must be a boolean on card #{card.get('number')}.")

    def key(card: Mapping[str, Any]) -> tuple[bool, bool, int]:
        position = card.get("position")
        return (
            not card.get("pinned", False),
            position is None,
            position if isinstance(position, int) else 0,
        )

    return sorted(ordered, key=key)
