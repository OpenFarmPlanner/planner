"""Admin site that opens on the superuser-only Nutzungsübersicht by default.

Django builds both the admin index and the persistent nav sidebar from
`AdminSite.get_app_list`, so adding the dashboard there keeps it reachable from
every admin page. For superusers, `/admin/` and default post-login redirects
land on that usage overview while the original model index stays available at
`admin:model_index` (`/admin/overview/`). Non-superuser staff keep their normal
permitted admin index and cannot access the dashboard.
"""

from functools import update_wrapper
from typing import Any

from django.contrib.admin import AdminSite
from django.contrib.admin.apps import AdminConfig
from django.contrib.auth import REDIRECT_FIELD_NAME
from django.contrib.auth.decorators import login_not_required
from django.http import HttpRequest, HttpResponse, HttpResponseRedirect
from django.urls import NoReverseMatch, URLPattern, URLResolver, path, reverse, reverse_lazy
from django.utils.decorators import method_decorator
from django.utils.translation import gettext_lazy as _
from django.views.decorators.cache import never_cache


class OpenFarmPlannerAdminSite(AdminSite):
    """Default admin site with superuser landing on the engagement dashboard."""

    def _usage_dashboard_url(self) -> str | None:
        """Return the usage overview URL, or None if not registered."""
        try:
            return reverse(
                f'{self.name}:farm_project_engagement',
                current_app=self.name,
            )
        except NoReverseMatch:
            return None

    def _default_landing_url(self, request: HttpRequest) -> str:
        """Send superusers to the usage overview and other staff to the index."""
        if request.user.is_superuser:
            dashboard_url = self._usage_dashboard_url()
            if dashboard_url:
                return dashboard_url
        return reverse(f'{self.name}:index', current_app=self.name)

    def get_urls(self) -> list[URLPattern | URLResolver]:
        """Expose the original model index at `overview/` before the catch-all."""
        def wrap(view: Any, cacheable: bool = False) -> Any:
            def wrapper(*args: Any, **kwargs: Any) -> Any:
                return self.admin_view(view, cacheable)(*args, **kwargs)

            wrapper.admin_site = self
            wrapper.login_url = reverse_lazy(f'{self.name}:login', current_app=self.name)
            return update_wrapper(wrapper, view)

        overview_url = path('overview/', wrap(self.model_index), name='model_index')
        return [overview_url, *super().get_urls()]

    def index(
        self,
        request: HttpRequest,
        extra_context: dict[str, Any] | None = None,
    ) -> HttpResponse:
        """Redirect superusers to the usage overview; keep staff on model index."""
        if request.user.is_superuser:
            dashboard_url = self._usage_dashboard_url()
            if dashboard_url:
                return HttpResponseRedirect(dashboard_url)
        return super().index(request, extra_context=extra_context)

    def model_index(
        self,
        request: HttpRequest,
        extra_context: dict[str, Any] | None = None,
    ) -> HttpResponse:
        """Render the original Django model index without redirecting superusers."""
        return super().index(request, extra_context=extra_context)

    @method_decorator(never_cache)
    @login_not_required
    def login(
        self,
        request: HttpRequest,
        extra_context: dict[str, Any] | None = None,
    ) -> HttpResponse:
        """Redirect to the usage overview after superuser login without a deep link."""
        if request.method == 'GET' and self.has_permission(request):
            return HttpResponseRedirect(self._default_landing_url(request))

        from django.contrib.admin.forms import AdminAuthenticationForm
        from django.contrib.auth.views import LoginView

        site = self
        index_url = reverse(f'{self.name}:index', current_app=self.name)

        class _AdminLoginView(LoginView):
            def get_default_redirect_url(self) -> str:
                return site._default_landing_url(self.request)

            def get_success_url(self) -> str:
                redirect_to = self.get_redirect_url()
                if not redirect_to or redirect_to == index_url:
                    return site._default_landing_url(self.request)
                return redirect_to

        context = {
            **self.each_context(request),
            'title': _('Log in'),
            'subtitle': None,
            'app_path': request.get_full_path(),
            'username': request.user.get_username(),
        }
        if (
            REDIRECT_FIELD_NAME not in request.GET
            and REDIRECT_FIELD_NAME not in request.POST
        ):
            context[REDIRECT_FIELD_NAME] = index_url
        context.update(extra_context or {})

        defaults = {
            'extra_context': context,
            'authentication_form': self.login_form or AdminAuthenticationForm,
            'template_name': self.login_template or 'admin/login.html',
        }
        request.current_app = self.name
        return _AdminLoginView.as_view(**defaults)(request)

    def get_app_list(
        self,
        request: HttpRequest,
        app_label: str | None = None,
    ) -> list[dict[str, Any]]:
        """Append the dashboard link to the Farm app, for superusers only."""
        app_list = super().get_app_list(request, app_label)
        if not request.user.is_superuser:
            return app_list
        dashboard_url = self._usage_dashboard_url()
        if not dashboard_url:
            return app_list
        for app in app_list:
            if app.get('app_label') != 'farm':
                continue
            app['models'].append({
                'model': None,
                'name': _('Nutzungsübersicht'),
                'object_name': 'EngagementDashboard',
                'perms': {'add': False, 'change': False, 'delete': False, 'view': True},
                'admin_url': dashboard_url,
                'add_url': None,
                'view_only': True,
            })
        return app_list


class OpenFarmPlannerAdminConfig(AdminConfig):
    """Install `OpenFarmPlannerAdminSite` as the default `admin.site`."""

    default_site = 'config.admin_site.OpenFarmPlannerAdminSite'
