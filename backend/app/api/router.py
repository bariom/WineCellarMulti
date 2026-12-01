from fastapi import APIRouter

from app.api.routes import (
    admin_offer_mail,
    admin_wine_offers,
    ai,
    announcements,
    auth,
    backup,
    billing,
    bottle_photos,
    catalog,
    catalog_baselines,
    catalog_completion,
    catalog_expansion,
    catalog_photos,
    coownership,
    demo_events,
    email_campaigns,
    households,
    imports,
    intelligence,
    inventory,
    map_places,
    merchants,
    monitoring,
    notifications,
    operations,
    public_wine_list,
    purchase_imports,
    sales,
    sensory_agent,
    sensory_references,
    session,
    spreadsheet_imports,
    storage,
    support,
    tags,
    taste_profiles,
    updates,
    wine_news,
    wine_offers,
    wines,
    wishlist,
)

api_router = APIRouter()
api_router.include_router(announcements.router, tags=["admin announcements"])
api_router.include_router(auth.router, tags=["auth"])
api_router.include_router(email_campaigns.router, tags=["admin email campaigns"])
api_router.include_router(demo_events.router, tags=["events"])
api_router.include_router(demo_events.admin_router, tags=["admin events"])
api_router.include_router(email_campaigns.public_router, tags=["email"])
api_router.include_router(billing.router, tags=["billing"])
api_router.include_router(ai.router, tags=["ai"])
api_router.include_router(households.router, tags=["household"])
api_router.include_router(imports.router, tags=["imports"])
api_router.include_router(backup.router, tags=["imports"])
api_router.include_router(purchase_imports.router, tags=["imports"])
api_router.include_router(spreadsheet_imports.router, tags=["imports"])
api_router.include_router(bottle_photos.router, tags=["imports"])
api_router.include_router(intelligence.router, tags=["intelligence"])
api_router.include_router(inventory.router, tags=["inventory"])
api_router.include_router(merchants.router, tags=["merchants"])
api_router.include_router(map_places.router, tags=["map"])
api_router.include_router(monitoring.router, tags=["monitoring"])
api_router.include_router(notifications.router, tags=["notifications"])
api_router.include_router(operations.router, tags=["operations"])
api_router.include_router(public_wine_list.router, tags=["restaurant public wine list"])
api_router.include_router(sales.router, tags=["sales"])
api_router.include_router(session.router, tags=["session"])
api_router.include_router(storage.router, tags=["storage"])
api_router.include_router(support.router, tags=["support"])
api_router.include_router(tags.router, tags=["tags"])
api_router.include_router(taste_profiles.router, tags=["taste profile"])
api_router.include_router(sensory_agent.router, tags=["sensory research"])
api_router.include_router(sensory_references.router, tags=["sensory references"])
api_router.include_router(catalog.router, prefix="/wines", tags=["catalog"])
api_router.include_router(catalog_photos.router, tags=["catalog"])
api_router.include_router(catalog_completion.router, tags=["catalog"])
api_router.include_router(catalog_expansion.router, tags=["catalog"])
api_router.include_router(catalog_baselines.router, tags=["catalog"])
api_router.include_router(wines.router, prefix="/wines", tags=["wines"])
api_router.include_router(coownership.router, tags=["co-ownership"])
api_router.include_router(wine_offers.router, tags=["wine-offers"])
api_router.include_router(admin_offer_mail.router, tags=["wine-offers"])
api_router.include_router(admin_wine_offers.router, tags=["wine-offers"])
api_router.include_router(wishlist.router, tags=["wishlist"])
api_router.include_router(wine_news.router, tags=["wine-pulse"])
api_router.include_router(updates.router, tags=["updates"])
