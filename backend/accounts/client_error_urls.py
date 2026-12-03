from django.urls import path

from .client_error_views import ApplicationIncidentView, TurnstileClientErrorView

urlpatterns = [
    path('application/', ApplicationIncidentView.as_view(), name='client-errors-application'),
    path('turnstile/', TurnstileClientErrorView.as_view(), name='client-errors-turnstile'),
]
