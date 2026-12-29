from __future__ import annotations

import logging
from collections.abc import Mapping
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model, login, logout, update_session_auth_hash
from django.contrib.auth.tokens import default_token_generator
from django.db import IntegrityError, transaction
from django.http import Http404, JsonResponse
from django.utils import timezone, translation
from django.utils.decorators import method_decorator
from django.utils.translation import gettext as _
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import permissions, serializers, status
from rest_framework.exceptions import Throttled
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.languages import (
    UI_LANGUAGE_AUTO,
    new_account_ui_language,
    resolve_email_language,
    resolve_request_language,
)
from config.responses import api_error_response
from farm.services.demo_project import DEMO_LANGUAGE_DEFAULT

from .activation_resend import activation_sender_address, register_resend_attempt
from .auth_abuse_alerts import (
    record_login_failure,
    record_registration_abuse,
    record_token_failure,
)
from .consent import get_pending_consent_changes, record_acceptance
from .data_export import build_personal_data_export
from .demo_access import guest_demo_forbidden_response, is_active_guest_demo_user
from .emails import (
    _send_activation_email,
    _send_email_change_confirmation_email,
    _send_password_reset_email,
    _uses_local_non_delivery_email_backend,
)
from .guest_demo import create_guest_demo_session, delete_guest_demo_session
from .models import (
    AccountDeletionRequest,
    AccountEmailChangeRequest,
    GuestDemoSession,
    PendingActivation,
    PublicProfile,
    UserProjectSettings,
)
from .operator_alerts import report_mail_failure
from .registration_abuse import record_registration_success, registration_ip_limit_exceeded
from .registration_alerts import (
    RegistrationAlertMixin,
    RegistrationFailure,
    report_registration_failure,
)
from .serializers import (
    AccountDeleteRequestSerializer,
    AccountEmailChangeConfirmSerializer,
    AccountEmailChangeRequestSerializer,
    AccountLanguageSerializer,
    AccountPasswordChangeSerializer,
    AccountProfileSerializer,
    AccountPublicProfileSerializer,
    AccountRestoreSerializer,
    ActivateSerializer,
    ConsentAcceptSerializer,
    ConsentChangesQuerySerializer,
    LoginSerializer,
    PasswordResetConfirmSerializer,
    PasswordResetRequestSerializer,
    RegisterSerializer,
    ResendActivationSerializer,
    TableEditHintEventSerializer,
    TaskDragHintEventSerializer,
    UserSerializer,
)
from .services import (
    _clear_activation_expiry,
    _decode_uid,
    _logout_all_user_sessions,
    _normalize_email,
    _set_activation_expiry,
    _validate_serializer_in_german,
)
from .services import (
    record_verified_email as _record_verified_email,
)
from .table_edit_hint import record_table_edit_hint_event, serialize_table_edit_hint
from .turnstile import TurnstileOutcome, turnstile_enabled, verify_turnstile_token

User = get_user_model()
ACCOUNT_DELETION_GRACE_DAYS = 14
logger = logging.getLogger(__name__)


def _de(message: str) -> str:
    with translation.override('de'):
        return _(message)


GENERIC_EMAIL_SENT_MESSAGE = _de('If the account exists, an email has been sent.')
REGISTRATION_EMAIL_SENT_MESSAGE = _de('Registration successful. Please check your email to activate your account.')
REGISTRATION_LOCAL_EMAIL_MESSAGE = _de(
    'Registration successful. In local development, the activation email is written to the server log/terminal and is not delivered to an inbox.'
)
REGISTRATION_EMAIL_SEND_FAILED_MESSAGE = (
    f'Dein Konto wurde erstellt, aber die Aktivierungs-E-Mail konnte nicht gesendet werden. '
    f'Bitte kontaktiere [{settings.SUPPORT_CONTACT_EMAIL}](mailto:{settings.SUPPORT_CONTACT_EMAIL}), '
    'damit wir dein Konto aktivieren oder dir den Link erneut senden können.'
)
GENERIC_EMAIL_SEND_FAILED_MESSAGE = (
    f'Die E-Mail konnte nicht gesendet werden. '
    f'Bitte kontaktiere [{settings.SUPPORT_CONTACT_EMAIL}](mailto:{settings.SUPPORT_CONTACT_EMAIL}).'
)
EMAIL_CHANGE_CONFIRMATION_SENT_MESSAGE = _de(
    'Wir haben dir einen Bestätigungslink an die neue E-Mail-Adresse gesendet. '
    'Deine aktuelle Login-E-Mail bleibt aktiv, bis du den Link bestätigst.'
)
EMAIL_CHANGE_CONFIRMATION_SUCCESS_MESSAGE = _de('Deine E-Mail-Adresse wurde erfolgreich aktualisiert.')
EMAIL_CHANGE_INVALID_LINK_MESSAGE = _de('Der Bestätigungslink ist ungültig oder abgelaufen.')
PASSWORD_UPDATED_MESSAGE = _de('Dein Passwort wurde erfolgreich geändert.')
PROFILE_UPDATED_MESSAGE = _de('Dein Profil wurde erfolgreich gespeichert.')
TURNSTILE_FAILED_MESSAGE = 'Die Sicherheitsprüfung ist fehlgeschlagen oder abgelaufen. Bitte versuche es erneut.'
TURNSTILE_UNAVAILABLE_MESSAGE = (
    'Die Sicherheitsprüfung ist gerade nicht erreichbar. Bitte versuche es in ein paar Minuten erneut.'
)


def _field_error_entries(
    codes: object, field: serializers.Field | None,
) -> list[dict[str, str | int]]:
    entries = []
    for code in codes if isinstance(codes, list) else [codes]:
        if not isinstance(code, str):
            continue
        entry: dict[str, str | int] = {'code': code}
        if code in ('min_length', 'max_length'):
            limit = getattr(field, code, None)
            if limit is not None:
                entry['limit'] = limit
        entries.append(entry)
    return entries


class AccountAPIView(APIView):
    _validation_serializer: serializers.Serializer | None = None

    def validate_serializer(self, serializer: serializers.Serializer) -> None:
        self._validation_serializer = serializer
        _validate_serializer_in_german(serializer)

    def handle_exception(self, exc: Exception) -> Response:
        response = super().handle_exception(exc)
        if isinstance(exc, serializers.ValidationError) and isinstance(response.data, dict):
            serializer = self._validation_serializer
            fields = serializer.fields if serializer is not None else {}
            codes = exc.get_codes()
            if isinstance(codes, dict):
                response.data = {
                    **response.data,
                    'field_errors': {
                        field: _field_error_entries(errors, fields.get(field))
                        for field, errors in codes.items()
                    },
                }
        return response


def _email_send_failed_response(message: str, status_code: int) -> Response:
    """Build the shared email-delivery failure envelope."""
    return api_error_response(
        code='email_send_failed',
        detail=message,
        status_code=status_code,
        message=message,
    )


def _password_confirmation_is_valid(user: User, password: str) -> bool:
    """Confirm a sensitive account action with the account password.

    Accounts created through Google/Microsoft have no usable password, so
    there is nothing to re-enter; the authenticated session is the only
    confirmation available for them. Accounts that do have a password must
    still provide it.
    """
    if not user.has_usable_password():
        return True
    return user.check_password(password)


def _registration_success_message() -> str:
    return REGISTRATION_LOCAL_EMAIL_MESSAGE if _uses_local_non_delivery_email_backend() else REGISTRATION_EMAIL_SENT_MESSAGE


def _turnstile_error_response(request: Request, client_ip: str | None) -> Response | None:
    """Verify the registration's Turnstile token; None means it may proceed."""
    if not turnstile_enabled():
        return None
    raw_token = request.data.get('turnstile_token', '') if isinstance(request.data, Mapping) else ''
    token = raw_token if isinstance(raw_token, str) else ''
    outcome = verify_turnstile_token(token, client_ip, request)
    if outcome is TurnstileOutcome.PASSED:
        return None
    if outcome is TurnstileOutcome.UNAVAILABLE:
        return api_error_response(
            code='turnstile_unavailable',
            detail=TURNSTILE_UNAVAILABLE_MESSAGE,
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    record_registration_abuse(request, operation='turnstile_failed')
    return api_error_response(
        code='turnstile_failed',
        detail=TURNSTILE_FAILED_MESSAGE,
        status_code=status.HTTP_400_BAD_REQUEST,
    )


@method_decorator(ensure_csrf_cookie, name='dispatch')
class CsrfTokenView(AccountAPIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request: Request) -> Response:
        return Response({'detail': _de(_('CSRF cookie set'))})


class RegisterView(RegistrationAlertMixin, AccountAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_register'
    # Opts this view into the globally registered EmailDomainRateThrottle.
    throttle_email_domain = True

    def post(self, request: Request) -> Response:
        # Honeypot: only automated clients fill this hidden field. Respond as
        # if registration succeeded so a bot cannot distinguish this from a
        # real success and adjust its behavior.
        honeypot_value = request.data.get('website', '') if isinstance(request.data, Mapping) else ''
        if str(honeypot_value).strip():
            logger.info('Discarded honeypot-triggered registration attempt')
            record_registration_abuse(request, operation='honeypot')
            return Response({'detail': _registration_success_message()}, status=status.HTTP_201_CREATED)

        client_ip = request.META.get('REMOTE_ADDR')
        if client_ip and registration_ip_limit_exceeded(client_ip):
            record_registration_abuse(request, operation='ip_registration_cap')
            raise Throttled()

        turnstile_error = _turnstile_error_response(request, client_ip)
        if turnstile_error is not None:
            return turnstile_error

        serializer = RegisterSerializer(data=request.data)
        self.validate_serializer(serializer)
        # The guest's resolved UI language becomes the new account's
        # preference, like a guest choice is promoted on sign-in.
        user = serializer.save(
            ui_language=new_account_ui_language(request.query_params.get('language')),
        )
        if client_ip:
            record_registration_success(client_ip)
        _set_activation_expiry(user)
        try:
            _send_activation_email(user, language=resolve_email_language(recipient=user, request=request))
        except Exception as exc:  # noqa: BLE001
            logger.exception(
                'Failed to send activation email after registration',
                extra={'user_id': user.id},
            )
            report_registration_failure(
                RegistrationFailure.VERIFICATION_EMAIL,
                request=request,
                exc=exc,
                email=user.email,
            )
            return _email_send_failed_response(
                REGISTRATION_EMAIL_SEND_FAILED_MESSAGE,
                status.HTTP_201_CREATED,
            )
        detail_message = _registration_success_message()
        return Response(
            {'detail': detail_message, 'sender_email': activation_sender_address()},
            status=status.HTTP_201_CREATED,
        )


class ActivateView(RegistrationAlertMixin, AccountAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_activation'

    def post(self, request: Request) -> Response:
        serializer = ActivateSerializer(data=request.data)
        self.validate_serializer(serializer)
        uid = _decode_uid(serializer.validated_data['uid'])
        if uid is None:
            record_token_failure(request, operation='activation_token')
            return api_error_response(
                code='invalid_activation_link',
                detail=_de(_('Invalid activation link.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        user = User.objects.filter(pk=uid).first()
        if user is None:
            record_token_failure(request, operation='activation_token')
            raise Http404
        pending = PendingActivation.objects.filter(user=user).first()
        if pending is not None and pending.activation_expires_at < timezone.now():
            user.delete()
            record_token_failure(request, operation='activation_token')
            return api_error_response(
                code='invalid_activation_token',
                detail=_de(_('Invalid or expired activation token.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        token = serializer.validated_data['token']
        if not default_token_generator.check_token(user, token):
            record_token_failure(request, operation='activation_token')
            return api_error_response(
                code='invalid_activation_token',
                detail=_de(_('Invalid or expired activation token.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        user.is_active = True
        user.save(update_fields=['is_active'])
        _clear_activation_expiry(user)
        _record_verified_email(user, user.email)
        login(request, user)
        return Response(UserSerializer(user).data)


def _requested_demo_preference(request: Request) -> str | None:
    """The optional ``ui_language`` of a guest-demo start ('auto' or 'en-US')."""
    value = request.data.get('ui_language') if isinstance(request.data, Mapping) else None
    return value if isinstance(value, str) else None


class GuestDemoStartView(AccountAPIView):
    """Start an isolated, anonymous demo session."""

    permission_classes = [permissions.AllowAny]
    throttle_scope = 'guest_demo_start'

    def post(self, request: Request) -> Response:
        existing_guest_demo = (
            GuestDemoSession.objects.filter(user=request.user).first()
            if request.user.is_authenticated
            else None
        )
        if request.user.is_authenticated:
            logout(request)
        if existing_guest_demo is not None:
            delete_guest_demo_session(existing_guest_demo)
        demo_session = create_guest_demo_session(
            language_code=resolve_request_language(request, default=DEMO_LANGUAGE_DEFAULT),
            requested_preference=_requested_demo_preference(request),
        )
        login(request, demo_session.user)
        request.session['guest_demo_session_id'] = demo_session.id
        return Response(UserSerializer(demo_session.user).data, status=status.HTTP_201_CREATED)


class GuestDemoEndView(AccountAPIView):
    """End the current guest session and delete its temporary data."""

    def post(self, request: Request) -> Response:
        demo_id = request.session.get('guest_demo_session_id')
        demo_session = GuestDemoSession.objects.filter(id=demo_id, user=request.user).first()
        if demo_session is None:
            demo_session = GuestDemoSession.objects.filter(user=request.user).first()
        logout(request)
        if demo_session is not None:
            delete_guest_demo_session(demo_session)
        return Response(status=status.HTTP_204_NO_CONTENT)


class LoginView(AccountAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_login'

    def post(self, request: Request) -> Response:
        serializer = LoginSerializer(data=request.data)
        self.validate_serializer(serializer)

        email = _normalize_email(serializer.validated_data['email'])
        password = serializer.validated_data['password']

        user = User.objects.filter(email__iexact=email).first()
        if user is None or not user.check_password(password):
            record_login_failure(request, operation='login')
            return api_error_response(
                code='invalid_credentials',
                detail=_de(_('Invalid credentials.')),
                status_code=status.HTTP_401_UNAUTHORIZED,
            )

        deletion = AccountDeletionRequest.objects.filter(user=user).first()
        if deletion and deletion.is_pending and deletion.scheduled_deletion_at is not None and deletion.scheduled_deletion_at > timezone.now():
            return api_error_response(
                code='account_pending_deletion',
                detail=_de(_('This account is pending deletion. You can still restore it.')),
                status_code=status.HTTP_403_FORBIDDEN,
                scheduled_deletion_at=deletion.scheduled_deletion_at.isoformat(),
            )

        if not user.is_active:
            return api_error_response(
                code='account_not_activated',
                detail=_de(_('Account is not activated yet.')),
                status_code=status.HTTP_403_FORBIDDEN,
                sender_email=activation_sender_address(),
            )

        login(request, user)
        return Response(UserSerializer(user).data)


class LogoutView(AccountAPIView):
    def post(self, request: Request) -> Response:
        logout(request)
        return Response({'detail': _de(_('Logged out.'))})


class MeView(AccountAPIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request: Request) -> Response:
        if not request.user.is_authenticated:
            # 200 rather than 401: this is a routine "is anyone logged in?"
            # probe every page load makes, not a failed request for
            # protected data, and a non-2xx response here shows up as a
            # spurious error in the browser console/network log on every
            # anonymous visit.
            return Response({'authenticated': False})
        return Response({'authenticated': True, **UserSerializer(request.user).data})


class ConsentAcceptView(AccountAPIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request: Request) -> Response:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        serializer = ConsentAcceptSerializer(data=request.data)
        self.validate_serializer(serializer)
        record_acceptance(request.user, serializer.validated_data['document'])
        return Response(UserSerializer(request.user).data)


class ConsentChangesView(AccountAPIView):
    """What changed in the documents the signed-in user still has to accept."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request: Request) -> Response:
        serializer = ConsentChangesQuerySerializer(data=request.query_params)
        self.validate_serializer(serializer)
        language = serializer.validated_data['language']
        return Response({'changes': get_pending_consent_changes(request.user, language)})


class AccountProfileView(AccountAPIView):
    def patch(self, request: Request) -> Response:
        serializer = AccountProfileSerializer(data=request.data)
        self.validate_serializer(serializer)
        display_name = serializer.validated_data['display_name'].strip()
        request.user.first_name = display_name
        request.user.save(update_fields=['first_name'])
        return Response({'detail': PROFILE_UPDATED_MESSAGE, 'user': UserSerializer(request.user).data})


class AccountPublicProfileView(AccountAPIView):
    def patch(self, request: Request) -> Response:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        serializer = AccountPublicProfileSerializer(data=request.data, context={'request': request})
        self.validate_serializer(serializer)
        public_display_name = serializer.validated_data['public_display_name'].strip()
        try:
            PublicProfile.objects.update_or_create(user=request.user, defaults={'public_display_name': public_display_name})
        except IntegrityError:
            raise serializers.ValidationError(
                {'public_display_name': ['Dieser Name wird bereits verwendet.']},
                code='public_display_name_taken',
            ) from None
        return Response({'detail': PROFILE_UPDATED_MESSAGE, 'user': UserSerializer(request.user).data})


class AccountLanguageView(AccountAPIView):
    """Reads and stores the signed-in user's personal UI language preference.

    Deliberately a user-level setting and not a project setting: members of the
    same project must be able to use it in different languages at once.
    """

    # Stated explicitly rather than relying on the project-wide default: this
    # endpoint writes to the user's stored settings, so it must never be
    # reachable anonymously even if that default changes.
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request: Request) -> Response:
        settings_row = getattr(request.user, 'project_settings', None)
        return Response({
            'ui_language': getattr(settings_row, 'ui_language', UI_LANGUAGE_AUTO) or UI_LANGUAGE_AUTO,
        })

    def put(self, request: Request) -> Response:
        serializer = AccountLanguageSerializer(data=request.data)
        self.validate_serializer(serializer)
        ui_language = serializer.validated_data['ui_language']
        UserProjectSettings.objects.update_or_create(
            user=request.user,
            defaults={'ui_language': ui_language},
        )
        request.user.refresh_from_db()
        return Response({'ui_language': ui_language, 'user': UserSerializer(request.user).data})


class AccountTableEditHintView(AccountAPIView):
    """Reads and updates the shared state of the inline table edit hint.

    One flag and one counter for all inline-editing tables, stored per user so
    the hint does not come back on every device.
    """

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request: Request) -> Response:
        return Response(serialize_table_edit_hint(getattr(request.user, 'project_settings', None)))

    def post(self, request: Request) -> Response:
        serializer = TableEditHintEventSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        state = record_table_edit_hint_event(request.user, serializer.validated_data['event'])
        return Response(state)


class AccountEmailChangeRequestView(AccountAPIView):
    throttle_scope = 'auth_password_reset_request'

    def post(self, request: Request) -> Response:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        serializer = AccountEmailChangeRequestSerializer(data=request.data, context={'request': request})
        self.validate_serializer(serializer)

        if not _password_confirmation_is_valid(request.user, serializer.validated_data.get('current_password', '')):
            return api_error_response(
                code='invalid_password',
                detail=_de(_('Invalid password.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        AccountEmailChangeRequest.objects.filter(user=request.user, confirmed_at__isnull=True).delete()
        email_change_request = AccountEmailChangeRequest.objects.create(
            user=request.user,
            new_email=serializer.validated_data['new_email'],
            expires_at=timezone.now() + timedelta(hours=24),
        )

        try:
            _send_email_change_confirmation_email(
                request.user,
                email_change_request,
                language=resolve_email_language(recipient=request.user, request=request),
            )
        except Exception:  # noqa: BLE001
            if not _uses_local_non_delivery_email_backend():
                report_mail_failure('email_change', request=request)
            email_change_request.delete()
            return _email_send_failed_response(
                GENERIC_EMAIL_SEND_FAILED_MESSAGE,
                status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        return Response({'detail': EMAIL_CHANGE_CONFIRMATION_SENT_MESSAGE})


class AccountEmailChangeConfirmView(AccountAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_password_reset_confirm'

    def post(self, request: Request) -> Response:
        serializer = AccountEmailChangeConfirmSerializer(data=request.data)
        self.validate_serializer(serializer)

        uid = _decode_uid(serializer.validated_data['uid'])
        if uid is None:
            record_token_failure(request, operation='email_change_token')
            return api_error_response(
                code='invalid_email_change_link',
                detail=EMAIL_CHANGE_INVALID_LINK_MESSAGE,
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        user = User.objects.filter(pk=uid, is_active=True).first()
        if user is None:
            record_token_failure(request, operation='email_change_token')
            return api_error_response(
                code='invalid_email_change_link',
                detail=EMAIL_CHANGE_INVALID_LINK_MESSAGE,
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        request_obj = AccountEmailChangeRequest.objects.filter(
            id=serializer.validated_data['request_id'],
            user=user,
            confirmed_at__isnull=True,
        ).first()
        if request_obj is None or request_obj.expires_at <= timezone.now():
            record_token_failure(request, operation='email_change_token')
            return api_error_response(
                code='invalid_email_change_link',
                detail=EMAIL_CHANGE_INVALID_LINK_MESSAGE,
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        if not default_token_generator.check_token(user, serializer.validated_data['token']):
            record_token_failure(request, operation='email_change_token')
            return api_error_response(
                code='invalid_email_change_link',
                detail=EMAIL_CHANGE_INVALID_LINK_MESSAGE,
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        if User.objects.filter(email__iexact=request_obj.new_email).exclude(pk=user.pk).exists():
            return api_error_response(
                code='email_already_exists',
                detail=_de(_('An account with this email already exists.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        user.email = request_obj.new_email
        user.save(update_fields=['email'])
        # The confirmation link was delivered to the new address, so it is
        # verified. Keeping the allauth record in sync keeps social account
        # linking (accounts.social_linking) working after an email change.
        _record_verified_email(user, request_obj.new_email)
        request_obj.confirmed_at = timezone.now()
        request_obj.save(update_fields=['confirmed_at', 'updated_at'])
        return Response({'detail': EMAIL_CHANGE_CONFIRMATION_SUCCESS_MESSAGE})


class AccountPasswordChangeView(AccountAPIView):
    def post(self, request: Request) -> Response:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        serializer = AccountPasswordChangeSerializer(data=request.data, context={'request': request})
        self.validate_serializer(serializer)

        if not request.user.check_password(serializer.validated_data['current_password']):
            return api_error_response(
                code='invalid_password',
                detail=_de(_('Invalid password.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        request.user.set_password(serializer.validated_data['new_password'])
        request.user.save(update_fields=['password'])
        update_session_auth_hash(request, request.user)
        return Response({'detail': PASSWORD_UPDATED_MESSAGE})


class AccountDeleteRequestView(AccountAPIView):
    """Mark the authenticated account for delayed deletion after password confirmation."""

    def post(self, request: Request) -> Response:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        serializer = AccountDeleteRequestSerializer(data=request.data)
        self.validate_serializer(serializer)

        user = request.user
        if not _password_confirmation_is_valid(user, serializer.validated_data.get('password', '')):
            return api_error_response(
                code='invalid_password',
                detail=_de(_('Invalid password.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        now = timezone.now()
        scheduled = now + timedelta(days=ACCOUNT_DELETION_GRACE_DAYS)
        deletion, created_flag = AccountDeletionRequest.objects.get_or_create(user=user)
        deletion.deletion_requested_at = now
        deletion.scheduled_deletion_at = scheduled
        deletion.save(update_fields=['deletion_requested_at', 'scheduled_deletion_at', 'updated_at'])

        user.is_active = False
        user.save(update_fields=['is_active'])

        logger.info(
            'Account deletion requested',
            extra={
                'account_deletion_event': 'requested',
                'account_deletion_request_id': deletion.pk,
                'user_id': user.pk,
                'deletion_requested_at': now.isoformat(),
                'scheduled_deletion_at': scheduled.isoformat(),
                'created_request': created_flag,
            },
        )

        logout(request)
        _logout_all_user_sessions(user.id)

        return Response(
            {
                'detail': _de(_('Your account was marked for deletion.')),
                'scheduled_deletion_at': scheduled.isoformat(),
            },
            status=status.HTTP_200_OK,
        )


class AccountRestoreView(AccountAPIView):
    """Restore an account that is pending deletion within the grace period."""

    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_login'

    def post(self, request: Request) -> Response:
        serializer = AccountRestoreSerializer(data=request.data)
        self.validate_serializer(serializer)
        email = _normalize_email(serializer.validated_data['email'])
        password = serializer.validated_data['password']

        user = User.objects.filter(email__iexact=email).first()
        if user is None or not user.check_password(password):
            record_login_failure(request, operation='account_restore')
            return api_error_response(
                code='invalid_restore_credentials',
                detail=_de(_('Invalid credentials.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        # Locked like final deletion, so a restore and the deletion of the same
        # account cannot interleave at the end of the recovery window.
        deletion = (
            AccountDeletionRequest.objects.select_for_update().filter(user=user).first()
        )
        if deletion is None or not deletion.is_pending or deletion.scheduled_deletion_at is None:
            return api_error_response(
                code='invalid_restore_credentials',
                detail=_de(_('Invalid credentials.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        if deletion.scheduled_deletion_at <= timezone.now():
            return api_error_response(
                code='deletion_grace_period_expired',
                detail=_de(_('The deletion grace period has expired.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        deletion.clear_schedule()
        user.is_active = True
        user.save(update_fields=['is_active'])

        logger.info(
            'Account deletion restored',
            extra={
                'account_deletion_event': 'restored',
                'account_deletion_request_id': deletion.pk,
                'user_id': user.pk,
            },
        )

        login(request, user)
        return Response(UserSerializer(user).data)


class AccountStatusView(AccountAPIView):
    """Return deletion scheduling state for the authenticated account."""

    def get(self, request: Request) -> Response:
        deletion = AccountDeletionRequest.objects.filter(user=request.user).first()
        return Response(
            {
                'pending_deletion': bool(deletion and deletion.is_pending),
                'scheduled_deletion_at': deletion.scheduled_deletion_at.isoformat() if deletion and deletion.scheduled_deletion_at else None,
                'deleted_at': deletion.deleted_at.isoformat() if deletion and deletion.deleted_at else None,
            }
        )


class AccountDataExportView(AccountAPIView):
    """Return a structured JSON export of the authenticated user's data."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request: Request) -> JsonResponse:
        if is_active_guest_demo_user(request.user):
            forbidden = guest_demo_forbidden_response()
            return JsonResponse(forbidden.data, status=forbidden.status_code)
        payload = build_personal_data_export(request.user)
        response = JsonResponse(payload, json_dumps_params={'indent': 2})
        response['Content-Disposition'] = 'attachment; filename="openfarmplanner-data-export.json"'
        return response


class ResendActivationView(RegistrationAlertMixin, AccountAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_resend_activation'

    def post(self, request: Request) -> Response:
        serializer = ResendActivationSerializer(data=request.data)
        self.validate_serializer(serializer)
        email = _normalize_email(serializer.validated_data['email'])

        # Checked before the account lookup so unknown, active and pending
        # addresses share the same limits and indistinguishable responses.
        decision = register_resend_attempt(email)
        if not decision.allowed:
            return _resend_limited_response(decision.limit_reached, decision.retry_after_seconds)

        user = User.objects.filter(email__iexact=email).first()
        if user is not None and not user.is_active:
            _set_activation_expiry(user)
            try:
                _send_activation_email(user, language=resolve_email_language(recipient=user, request=request))
            except Exception as exc:  # noqa: BLE001
                logger.exception(
                    'Failed to resend activation email',
                    extra={'user_id': user.id},
                )
                report_registration_failure(
                    RegistrationFailure.VERIFICATION_EMAIL,
                    request=request,
                    exc=exc,
                    email=user.email,
                )
                return _email_send_failed_response(
                    GENERIC_EMAIL_SEND_FAILED_MESSAGE,
                    status.HTTP_503_SERVICE_UNAVAILABLE,
                )

        return Response({
            'detail': GENERIC_EMAIL_SENT_MESSAGE,
            'sender_email': activation_sender_address(),
            'cooldown_seconds': settings.ACTIVATION_RESEND_COOLDOWN_SECONDS,
        })


def _resend_limited_response(limit_reached: bool, retry_after_seconds: int) -> Response:
    if limit_reached:
        response = api_error_response(
            code='activation_resend_limit_reached',
            detail=_de(_('Maximum number of attempts reached. Please try again later.')),
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            retry_after=retry_after_seconds,
        )
    else:
        response = api_error_response(
            code='activation_resend_cooldown',
            detail=_de(_('Please wait before requesting another email.')),
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            retry_after=retry_after_seconds,
        )
    response['Retry-After'] = str(retry_after_seconds)
    return response


class PasswordResetRequestView(AccountAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_password_reset_request'

    def post(self, request: Request) -> Response:
        serializer = PasswordResetRequestSerializer(data=request.data)
        self.validate_serializer(serializer)
        email = _normalize_email(serializer.validated_data['email'])

        user = User.objects.filter(email__iexact=email, is_active=True).first()
        if user is not None:
            try:
                _send_password_reset_email(user, language=resolve_email_language(recipient=user, request=request))
            except Exception:  # noqa: BLE001
                if not _uses_local_non_delivery_email_backend():
                    report_mail_failure('password_reset')
                # Keep the response identical for registered and unknown addresses.

        return Response({'detail': GENERIC_EMAIL_SENT_MESSAGE})


class PasswordResetConfirmView(AccountAPIView):
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'auth_password_reset_confirm'

    def post(self, request: Request) -> Response:
        serializer = PasswordResetConfirmSerializer(data=request.data)
        self.validate_serializer(serializer)
        uid = _decode_uid(serializer.validated_data['uid'])
        if uid is None:
            record_token_failure(request, operation='password_reset_token')
            return api_error_response(
                code='invalid_password_reset_link',
                detail=_de(_('Invalid reset link.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        user = User.objects.filter(pk=uid, is_active=True).first()
        if user is None:
            record_token_failure(request, operation='password_reset_token')
            return api_error_response(
                code='invalid_password_reset_link',
                detail=_de(_('Invalid reset link.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        token = serializer.validated_data['token']
        if not default_token_generator.check_token(user, token):
            record_token_failure(request, operation='password_reset_token')
            return api_error_response(
                code='invalid_password_reset_token',
                detail=_de(_('Invalid or expired reset token.')),
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        user.set_password(serializer.validated_data['password'])
        user.save(update_fields=['password'])
        return Response({'detail': _de(_('Password has been reset successfully.'))})


class AccountTaskDragHintView(AccountAPIView):
    """Retire the optional task-moving introduction for the authenticated user."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request: Request) -> Response:
        row = getattr(request.user, 'project_settings', None)
        return Response({'done': getattr(row, 'task_drag_hint_done', False)})

    def post(self, request: Request) -> Response:
        serializer = TaskDragHintEventSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            row, _ = (
                UserProjectSettings.objects.select_for_update().get_or_create(user=request.user)
            )
            if row.hint_generation == 0 and not row.task_drag_hint_done:
                row.task_drag_hint_done = True
                row.save(update_fields=['task_drag_hint_done', 'updated_at'])
        return Response({'done': row.task_drag_hint_done})
