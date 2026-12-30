"""HTTP surface of the community board (docs/community-board.md).

Never declare ``api_token_actions`` here: the board is closed to API tokens and
MCP connections, which also keeps it out of the published API reference.
"""
from __future__ import annotations

from typing import Any

from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from community import services
from community.models import CommunityReply, CommunityTopic
from community.permissions import BoardViewer, CommunityBoardPermission
from community.queries import list_topics, similar_topics, visible_topics
from community.serializers import (
    ReplyCreateSerializer,
    ReplySerializer,
    ReplyTextSerializer,
    SimilarTopicSerializer,
    SimilarTopicsQuerySerializer,
    TopicCreateSerializer,
    TopicDetailSerializer,
    TopicListQuerySerializer,
    TopicListSerializer,
    TopicModerationSerializer,
    TopicTextSerializer,
)
from config.pagination import OpenFarmPlannerPageNumberPagination
from crops.agent_api.permissions import CropLibraryTokenAccessPermission
from farm.agent_api.permissions import ApiTokenAccessPermission
from farm.services.public_pseudonyms import number_topic_authors


class CommunityPagination(OpenFarmPlannerPageNumberPagination):
    page_size = 20
    max_page_size = 100


class CommunityViewSet(viewsets.GenericViewSet):
    permission_classes = [
        ApiTokenAccessPermission, CropLibraryTokenAccessPermission, CommunityBoardPermission,
    ]
    pagination_class = CommunityPagination
    lookup_value_regex = r'\d+'
    # Write throttle scope per action, on top of the per-user write budget.
    write_throttle_scopes: dict[str, str] = {}

    def get_throttles(self) -> list[Any]:
        if self.request.method not in permissions.SAFE_METHODS:
            self.throttle_scope = self.write_throttle_scopes.get(self.action)
        return super().get_throttles()

    @staticmethod
    def _validated(serializer_class: type, data: Any, **kwargs: Any) -> dict[str, Any]:
        serializer = serializer_class(data=data, **kwargs)
        serializer.is_valid(raise_exception=True)
        return serializer.validated_data

    def _reply_context(self, topic: CommunityTopic) -> dict[str, Any]:
        """Viewer and per-topic author numbers, whose order covers every reply."""
        authors = topic.replies.select_related('created_by__public_profile').defer('body')
        return {
            'viewer': BoardViewer.of(self.request),
            'topic': topic,
            'anonymous_numbers': number_topic_authors(topic, authors),
        }


class CommunityTopicViewSet(CommunityViewSet):
    write_throttle_scopes = {
        'create': 'community_topic',
        'partial_update': 'community_post',
        'replies': 'community_post',
        'vote': 'community_vote',
    }

    def _topic(self, pk: str | None) -> CommunityTopic:
        return get_object_or_404(visible_topics(self.request.user.pk), pk=pk)

    def _detail(self, pk: Any, status_code: int = status.HTTP_200_OK) -> Response:
        serializer = TopicDetailSerializer(
            self._topic(pk), context={'viewer': BoardViewer.of(self.request)},
        )
        return Response(serializer.data, status=status_code)

    def list(self, request: Request) -> Response:
        filters = self._validated(TopicListQuerySerializer, request.query_params)
        viewer = BoardViewer.of(request)
        page = self.paginate_queryset(list_topics(viewer.user_id, filters))
        response = self.get_paginated_response(
            TopicListSerializer(page, many=True, context={'viewer': viewer}).data,
        )
        response.data['can_create_topic'] = viewer.may_write
        return response

    def create(self, request: Request) -> Response:
        data = self._validated(TopicCreateSerializer, request.data)
        topic = services.create_topic(author=request.user, **data)
        return self._detail(topic.pk, status.HTTP_201_CREATED)

    def retrieve(self, request: Request, pk: str | None = None) -> Response:
        return self._detail(pk)

    def partial_update(self, request: Request, pk: str | None = None) -> Response:
        changes = self._validated(TopicTextSerializer, request.data, partial=True)
        services.edit_topic(int(pk), user=request.user, changes=changes)
        return self._detail(pk)

    def destroy(self, request: Request, pk: str | None = None) -> Response:
        services.delete_topic(int(pk), user=request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['get'])
    def similar(self, request: Request) -> Response:
        title = self._validated(SimilarTopicsQuerySerializer, request.query_params)['title']
        topics = similar_topics(request.user.pk, title)
        return Response({'results': SimilarTopicSerializer(topics, many=True).data})

    @action(detail=True, methods=['patch'])
    def moderation(self, request: Request, pk: str | None = None) -> Response:
        changes = self._validated(
            TopicModerationSerializer, request.data, partial=True,
        )
        services.moderate_topic(int(pk), moderator=request.user, changes=changes)
        return self._detail(pk)

    @action(detail=True, methods=['put', 'delete'])
    def vote(self, request: Request, pk: str | None = None) -> Response:
        change_vote = services.add_vote if request.method == 'PUT' else services.withdraw_vote
        change_vote(int(pk), user=request.user)
        topic = self._topic(pk)
        return Response({'vote_count': topic.vote_count, 'has_voted': topic.has_voted})

    @action(detail=True, methods=['get', 'post'])
    def replies(self, request: Request, pk: str | None = None) -> Response:
        if request.method == 'POST':
            return self._create_reply(request, pk)
        topic = self._topic(pk)
        page = self.paginate_queryset(topic.replies.select_related('created_by__public_profile'))
        return self.get_paginated_response(
            ReplySerializer(page, many=True, context=self._reply_context(topic)).data,
        )

    def _create_reply(self, request: Request, pk: str | None) -> Response:
        data = self._validated(ReplyCreateSerializer, request.data)
        reply = services.create_reply(
            int(pk), author=request.user, body=data['body'], parent_id=data.get('parent'),
        )
        context = self._reply_context(self._topic(pk))
        return Response(
            ReplySerializer(reply, context=context).data, status=status.HTTP_201_CREATED,
        )


class CommunityReplyViewSet(CommunityViewSet):
    write_throttle_scopes = {'partial_update': 'community_post'}

    def partial_update(self, request: Request, pk: str | None = None) -> Response:
        data = self._validated(ReplyTextSerializer, request.data)
        reply: CommunityReply = services.edit_reply(int(pk), user=request.user, body=data['body'])
        topic = get_object_or_404(visible_topics(request.user.pk), pk=reply.topic_id)
        return Response(ReplySerializer(reply, context=self._reply_context(topic)).data)

    def destroy(self, request: Request, pk: str | None = None) -> Response:
        services.delete_reply(int(pk), user=request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)
