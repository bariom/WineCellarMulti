from decimal import Decimal

from pydantic import BaseModel

from app.schemas.dashboard import DashboardWidgetPreference
from app.schemas.demo_event import SessionEvent, SessionEventReturn


class SessionResponse(BaseModel):
    authenticated: bool
    user_id: str | None = None
    user_email: str | None = None
    user_display_name: str | None = None
    active_household_id: str | None = None
    active_household_name: str | None = None
    active_household_mode: str = "private"
    restaurant_mode_available: bool = False
    membership_role: str | None = None
    is_app_admin: bool = False
    is_ambassador: bool = False
    ambassador_until: str | None = None
    is_demo: bool = False
    pending_approval: bool = False
    pending_email_verification: bool = False
    requires_legal_acceptance: bool = False
    legal_document_version: str = ""
    locale: str = "it"
    theme_preference: str = "system"
    news_email_opt_out: bool = False
    dashboard_focus: str = "collector"
    personal_dashboard_widgets: list[DashboardWidgetPreference] | None = None
    daily_wine_budget_chf: Decimal | None = None
    market_country: str = ""
    onboarding_completed: bool = False
    can_use_label_recognition: bool = False
    can_manage_wine_photos: bool = False
    cellar_ai_assistant_available: bool = False
    wine_shelf_scan_available: bool = False
    cellar_ai_assistant_subscribed: bool = False
    is_free_tier: bool = False
    free_tier_label_limit: int = 30
    can_use_personal_openai_key: bool = False
    has_active_entitlement: bool = False
    entitlement_valid_until: str | None = None
    entitlement_days_remaining: int | None = None
    event: SessionEvent | None = None
    event_return: SessionEventReturn | None = None


class PublicAppConfigResponse(BaseModel):
    free_tier_label_limit: int
    gift_month_price_cents: int = 600
    gift_year_price_cents: int = 6000
    gift_currency: str = "CHF"
    gift_ai_credit_usd: str = "2.00"
