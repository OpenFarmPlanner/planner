from rest_framework.routers import DefaultRouter

from .views import (
    PublicLibraryModeratorInvitationViewSet,
    PublicLibraryModeratorRequestViewSet,
    PublicLibraryModeratorRoleEventViewSet,
    PublicLibraryModeratorViewSet,
)

router = DefaultRouter()
router.register(
    r'moderator-requests',
    PublicLibraryModeratorRequestViewSet,
    basename='public-library-moderator-request',
)
router.register(r'moderators', PublicLibraryModeratorViewSet, basename='public-library-moderator')
router.register(
    r'moderator-invitations',
    PublicLibraryModeratorInvitationViewSet,
    basename='public-library-moderator-invitation',
)
router.register(
    r'moderator-role-events',
    PublicLibraryModeratorRoleEventViewSet,
    basename='public-library-moderator-role-event',
)

urlpatterns = router.urls
