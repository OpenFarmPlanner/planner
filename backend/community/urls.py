from rest_framework.routers import SimpleRouter

from .views import CommunityReplyViewSet, CommunityTopicViewSet

router = SimpleRouter()
router.register(r'topics', CommunityTopicViewSet, basename='community-topic')
router.register(r'replies', CommunityReplyViewSet, basename='community-reply')

urlpatterns = router.urls
