"""Project a local QA card's screenshot evidence for the dashboard."""

import re


def screenshot_evidence(card, screenshot_paths):
    """Use the gallery's existing paths, in order, and leave the card untouched."""
    annotations = card.get("screenshotEvidence", {})
    if not isinstance(annotations, dict):
        raise ValueError("screenshotEvidence must be an object keyed by screenshot path.")
    criterion_paths = {}
    for criterion in card.get("criteria", []):
        if "id" not in criterion and not annotations:
            continue
        criterion_id = criterion.get("id")
        if not isinstance(criterion_id, str) or not re.fullmatch(r"[a-z][a-z0-9-]*", criterion_id):
            raise ValueError(f"Invalid criterion ID: {criterion_id!r}")
        if criterion_id in criterion_paths:
            raise ValueError(f"Duplicate criterion ID: {criterion_id}")
        criterion_paths[criterion_id] = []

    paths = list(screenshot_paths)
    if missing := annotations.keys() - set(paths):
        raise ValueError(f"Screenshot evidence names unknown paths: {', '.join(sorted(missing))}")

    gallery = []
    for path in paths:
        if path not in annotations:
            gallery.append({"path": path, "caption": None, "criterionIds": []})
            continue
        annotation = annotations[path]
        if not isinstance(annotation, dict):
            raise ValueError(f"Invalid screenshot evidence for {path}.")
        caption = annotation.get("caption")
        if not isinstance(caption, str) or not caption.strip():
            raise ValueError(f"Missing scenario caption for {path}.")
        ids = annotation.get("criterionIds")
        if not isinstance(ids, list) or not ids or any(not isinstance(key, str) for key in ids):
            raise ValueError(f"Provide criterion IDs for {path}.")
        if len(set(ids)) != len(ids):
            raise ValueError(f"Repeated criterion ID for {path}.")
        for criterion_id in ids:
            if criterion_id not in criterion_paths:
                raise ValueError(f"Unknown criterion ID {criterion_id} for {path}.")
            if path not in criterion_paths[criterion_id]:
                criterion_paths[criterion_id].append(path)
        gallery.append({"path": path, "caption": caption.strip(), "criterionIds": ids.copy()})
    return {"gallery": gallery, "byCriterion": criterion_paths}
