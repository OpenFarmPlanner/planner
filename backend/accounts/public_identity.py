from typing import Any


def get_account_full_name(user: Any) -> str:
    """The private display name of an account, or an empty string."""
    return f'{user.first_name} {user.last_name}'.strip()


def get_account_identity_label(user: Any) -> str:
    """How people who may know the account see it: display name, else email address.

    Never the username: it is generated from the email address and means
    nothing to a reader. Empty when the account has neither or is gone.
    """
    if user is None:
        return ''
    return get_account_full_name(user) or user.email


def get_public_user_label(user: Any) -> str:
    """Only an explicitly chosen public name may identify a public contributor."""
    if user is None:
        return ''
    public_profile = getattr(user, 'public_profile', None)
    if public_profile and public_profile.public_display_name:
        return public_profile.public_display_name
    return ''
