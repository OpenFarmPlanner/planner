import io
import json
import logging

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import transaction
from django.http import HttpRequest, HttpResponse
from django.test import RequestFactory, TestCase, override_settings
from django.urls import path
from django.utils.functional import SimpleLazyObject
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from config.error_reports import OperatorEmailHandler, OperatorExceptionReporter
from config.version import VERSION

CLIENT_IP = '203.0.113.77'
FORWARDED_IP = '198.51.100.23'
# Everything a client sends that must not reach the email.
SECRETS = {
    'remote_addr': CLIENT_IP,
    'forwarded_for': FORWARDED_IP,
    'connecting_ip': '192.0.2.45',
    'user_agent': 'SecretBrowser/9.9 (SecretOS)',
    'authorization': 'Bearer secret-api-token',
    'referer': 'https://secret-referer.example/page',
    'session_cookie': 'secret-session-value',
    'csrf_cookie': 'secretcsrfcookievalue',
    'other_cookie': 'secret-tracking-cookie',
    'csrf_header': 'secretcsrfheadervalue',
    'query': 'secret-query-value',
    'post': 'secret-post-value',
    'file_name': 'secret-upload-name.txt',
    'file_content': 'secret-file-content',
    'username': 'secretusername',
    'email': 'secret.person@example.org',
}


def _fail() -> None:
    try:
        {}['missing-cause-key']
    except KeyError as error:
        raise ValueError('outer failure message') from error


class _BrokenApiView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = APIView.authentication_classes

    def post(self, request: Request, **_kwargs: str) -> Response:
        local_value = [request.query_params.dict(), request.data, request.META]
        _fail()
        return Response(local_value)

    get = post


@transaction.non_atomic_requests
def _untouched_user(_request: HttpRequest) -> HttpResponse:
    _fail()
    return HttpResponse()


urlpatterns = [
    path('api/broken/', _BrokenApiView.as_view()),
    path('api/invitations/<str:token>/', _BrokenApiView.as_view()),
    path('untouched/', _untouched_user),
]


@override_settings(
    DEBUG=False,
    ADMINS=[('Alerts', 'alerts@example.org')],
    EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend',
    ALLOWED_HOSTS=['testserver'],
    ROOT_URLCONF=__name__,
    DEPLOYMENT_ENVIRONMENT='staging',
    INTERNAL_IPS=[],
)
class OperatorErrorEmailTests(TestCase):
    """Send real reports through the handler configured in ``settings.LOGGING``."""

    def setUp(self) -> None:
        self.client.raise_request_exception = False
        handler = logging.getHandlerByName('error_console')
        previous = handler.stream
        self.log = handler.stream = io.StringIO()
        self.addCleanup(setattr, handler, 'stream', previous)

    def _sign_in(self) -> int:
        user = get_user_model().objects.create_user(
            username=SECRETS['username'], email=SECRETS['email'], password='x',
        )
        self.client.force_login(user)
        return user.pk

    def _send_loaded_request(self, url: str = '/api/broken/') -> mail.EmailMultiAlternatives:
        self.client.cookies['csrftoken'] = SECRETS['csrf_cookie']
        self.client.cookies['tracking'] = SECRETS['other_cookie']
        upload = SimpleUploadedFile(SECRETS['file_name'], SECRETS['file_content'].encode())
        response = self.client.post(
            f'{url}?q={SECRETS["query"]}',
            {'comment': SECRETS['post'], 'email': SECRETS['email'], 'upload': upload},
            REMOTE_ADDR=SECRETS['remote_addr'],
            HTTP_X_FORWARDED_FOR=SECRETS['forwarded_for'],
            HTTP_CF_CONNECTING_IP=SECRETS['connecting_ip'],
            HTTP_USER_AGENT=SECRETS['user_agent'],
            HTTP_AUTHORIZATION=SECRETS['authorization'],
            HTTP_REFERER=SECRETS['referer'],
            HTTP_X_CSRFTOKEN=SECRETS['csrf_header'],
        )
        self.assertEqual(response.status_code, 500)
        [message] = mail.outbox
        return message

    def _assert_no_secrets(self, message: mail.EmailMultiAlternatives) -> None:
        sent = message.message().as_string() + message.subject + message.body
        for name, value in SECRETS.items():
            self.assertNotIn(value, sent, name)
        session = self.client.cookies.get('sessionid')
        if session is not None:
            self.assertNotIn(session.value, sent)

    def test_configured_handler_is_the_minimal_one(self) -> None:
        self.assertIsInstance(logging.getHandlerByName('mail_admins'), OperatorEmailHandler)

    def test_report_contains_the_error_and_none_of_the_client_data(self) -> None:
        user_id = self._sign_in()

        message = self._send_loaded_request()

        self._assert_no_secrets(message)
        self.assertEqual(message.subject, '[Django] ERROR: ValueError at POST /api/broken/')
        self.assertEqual(message.alternatives, [])
        for expected in (
            'Time (UTC): 2',
            'Environment: staging',
            f'App release: {VERSION}',
            'Request: POST /api/broken/\n',
            f'User ID: {user_id}\n',
            'Exception: ValueError: outer failure message',
            'Traceback (most recent call last):',
            "KeyError: 'missing-cause-key'",
            'direct cause of the following exception',
            'in _fail',
            "raise ValueError('outer failure message') from error",
        ):
            self.assertIn(expected, message.body)
        for unwanted in (
            'INSTALLED_APPS', 'SECRET_KEY', 'MIDDLEWARE', 'HTTP_', 'COOKIE', 'local_value =',
            'EXTERNAL', 'Internal Server Error',
        ):
            self.assertNotIn(unwanted, message.subject + message.body)

    def test_server_log_keeps_its_content(self) -> None:
        self._send_loaded_request()

        self.assertIn('Internal Server Error: /api/broken/', self.log.getvalue())
        self.assertIn('ValueError: outer failure message', self.log.getvalue())

    def test_json_body_is_not_sent(self) -> None:
        response = self.client.post(
            '/api/broken/', json.dumps({'note': SECRETS['post']}), content_type='application/json',
        )

        self.assertEqual(response.status_code, 500)
        self._assert_no_secrets(mail.outbox[0])

    def test_anonymous_request_has_no_user_line(self) -> None:
        message = self._send_loaded_request()

        self._assert_no_secrets(message)
        self.assertNotIn('User ID', message.body)

    def test_user_the_request_never_loaded_is_left_out(self) -> None:
        self._sign_in()

        response = self.client.get('/untouched/')

        self.assertEqual(response.status_code, 500)
        self.assertNotIn('User ID', mail.outbox[0].body)

    def test_report_runs_no_query_to_load_the_user(self) -> None:
        user_id = self._sign_in()
        request = RequestFactory().get('/api/broken/')
        request.user = SimpleLazyObject(lambda: get_user_model().objects.get(pk=user_id))
        reporter = OperatorExceptionReporter(request, ValueError, ValueError('x'), None)

        with self.assertNumQueries(0):
            text = reporter.get_traceback_text()

        self.assertNotIn('User ID', text)

    def test_invitation_token_in_the_path_is_masked(self) -> None:
        message = self._send_loaded_request('/api/invitations/secret-invite-token/')

        self.assertIn('Request: POST /api/invitations/<token>/', message.body)
        self.assertNotIn('secret-invite-token', message.subject + message.body)

    def test_record_without_exception_or_request_shows_its_message(self) -> None:
        logging.getLogger('django.security.SuspiciousOperation').error('Plain %s', 'failure')

        [message] = mail.outbox
        self.assertEqual(message.subject, '[Django] ERROR: Error')
        self.assertIn('Message: Plain failure', message.body)
        self.assertNotIn('Request:', message.body)

    def test_exc_info_outside_an_exception_keeps_the_message(self) -> None:
        logging.getLogger('django.request').error('No active exception', exc_info=True)

        self.assertIn('Message: No active exception', mail.outbox[0].body)

    def test_failing_user_lookup_does_not_break_the_report(self) -> None:
        def broken_user() -> None:
            raise RuntimeError('database is gone')

        request = RequestFactory().get('/api/broken/')
        for user in (object(), SimpleLazyObject(broken_user)):
            request.user = user
            text = OperatorExceptionReporter(request, ValueError, ValueError('x'), None)
            self.assertNotIn('User ID', text.get_traceback_text())

    def test_lone_surrogate_in_the_message_still_sends(self) -> None:
        # Handed to the handler directly: pytest's log capture cannot carry a surrogate.
        error = ValueError('bad \ud800 value')
        record = logging.LogRecord(
            'django.request', logging.ERROR, '', 1, 'failed', (), (ValueError, error, None),
        )

        logging.getHandlerByName('mail_admins').handle(record)

        self.assertIn('bad \\ud800 value', mail.outbox[0].body)

    def test_html_report_holds_no_more_than_the_text_report(self) -> None:
        request = RequestFactory().get('/api/broken/', {'q': SECRETS['query']})
        reporter = OperatorExceptionReporter(request, ValueError, ValueError('<b>'), None)

        html = reporter.get_traceback_html()

        self.assertIn('&lt;b&gt;', html)
        self.assertNotIn(SECRETS['query'], html)

    def test_no_recipients_sends_nothing(self) -> None:
        with self.settings(ADMINS=[]):
            logging.getLogger('django.request').error('boom')

        self.assertEqual(mail.outbox, [])
