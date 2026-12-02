"""Present evidence for checked Graphic writes that found a newer saved state."""

from dataclasses import dataclass
from datetime import datetime

from rest_framework.exceptions import APIException

from farm.agent_api.permissions import get_request_api_token
from farm.history.actors import confirmed_conflict_attribution
from farm.history.records import _entity_type_for, _serialize_instance
from farm.models import EntityRevision


@dataclass(frozen=True)
class GraphicConflict:
    subject: str
    revision: tuple[int, str, int] | None = None

    @classmethod
    def from_updated_record(cls, subject, record, expected: datetime | None):
        """The caller holds the record lock used by the failed version check."""
        if expected is None or expected >= record.updated_at:
            return cls(subject)
        kind = _entity_type_for(record)
        latest = EntityRevision.objects.filter(
            project_id=record.project_id, entity_type=kind, object_id=record.pk,
        ).order_by('-pk').first()
        if latest is None or latest.created_at < record.updated_at:
            return cls(subject)
        saved = {key: value for key, value in latest.snapshot.items() if not key.startswith('_')}
        if saved != _serialize_instance(record):
            return cls(subject)
        return cls(subject, (latest.pk, kind, record.pk))

    def payload(self, request):
        data = {'subject': self.subject, 'actor': 'unknown'}
        if self.revision is None or get_request_api_token(request) is not None:
            return data
        revision_id, entity_type, object_id = self.revision
        evidence = confirmed_conflict_attribution(
            request, revision_id=revision_id, entity_type=entity_type, object_id=object_id,
        )
        data['actor'] = evidence.actor
        if evidence.occurred_at is not None:
            data['occurred_at'] = evidence.occurred_at.isoformat()
        if evidence.historical_name and evidence.actor == 'other':
            data['name'] = evidence.historical_name
        return data


class GraphicMutationConflict(APIException):
    status_code = 409

    def __init__(self, detail=None, *, conflict: GraphicConflict | None = None):
        super().__init__(detail)
        self.graphic_conflict = conflict
