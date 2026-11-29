/*
 * Analytics dashboard (/analytics/): which PostHog project each app lives in,
 * and which of its events mean what. Project ids are not secret; the PostHog
 * key is never stored in this repo (it is pasted into the page and kept in
 * the browser only).
 *
 * Every event field is a list, so an app can map several events to one idea.
 * Leave a list empty and the section that needs it hides itself.
 */
(function (root) {
    var HOST = 'https://us.posthog.com';

    var APPS = [
        {
            id: 'kadak',
            name: 'Kadak Chai',
            project: 660284,
            // PostHog crash tracking (errorTrackingConfig in the app's PostHog setup). Flip to true once it ships.
            crashTracking: true,
            color: '#F4A300',
            about: 'Idle tycoon game: run a chai stall in an Indian city, unlock stalls, hire ustaads, chain outlets.',
            // Game progress: these events carry `outlet` = outlets opened so far (0 on the first outlet),
            // so the outlet a player is running is outlet + 1. Players can switch back to older outlets, so a later event can
            // carry a lower number: always take each player's max. Drives the "Outlets reached" section.
            progress: {
                prop: 'outlet',
                offset: 1,
                events: ['session_start', 'stall_unlocked', 'outlet_opened', 'nuskha_bought', 'ustaad_hired', 'stuck_20min',
                    'review_prompted', 'feature_unlocked'],
                stepEvent: 'outlet_opened'
            },
            events: {
                install: [],
                open: ['session_start'],
                signup: [],
                paywall: ['offer_shown'],
                paywallClose: [],
                purchaseStart: ['purchase_started'],
                purchaseDone: ['purchase', 'rc_non_subscription_purchase_event'],
                purchaseCancel: ['purchase_cancelled'],
                purchaseFail: [],
                restore: ['restore_purchases'],
                onboarding: ['city_chosen', 'tutorial_step', 'stall_unlocked', 'ustaad_hired', 'goal_reached'],
                core: ['stall_unlocked', 'ustaad_hired', 'nuskha_bought', 'boost_started', 'task_completed',
                    'daily_claimed', 'training_started', 'outlet_switched', 'kesar_upgrade_bought', 'season_tier_reached'],
                errors: ['$exception'],
                friction: ['action_rejected', 'stuck_20min', 'locked_tab_tapped'],
                rage: ['$rageclick'],
                growth: ['share_opened', 'review_prompted', 'notification_opened', 'returned_after_3d', 'feedback_opened',
                    'app_link_opened'],
                ads: { requested: ['ad_requested'], loaded: ['ad_loaded'], watched: ['ad_watched'],
                    failed: ['ad_load_failed', 'ad_failed'], closedEarly: ['ad_closed_early'] }
            },
            glossary: {
                session_start: 'game session started',
                offer_shown: 'in-game shop offer shown (the paywall)',
                purchase: 'in-app purchase completed',
                city_chosen: 'picked a starting city (first step of the tutorial)',
                tutorial_step: 'advanced one tutorial step',
                stall_unlocked: 'unlocked a new chai stall',
                ustaad_hired: 'hired an ustaad (manager)',
                nuskha_bought: 'bought a recipe upgrade',
                boost_started: 'started a boost',
                stuck_20min: 'player made no progress for 20 minutes',
                action_rejected: 'tapped something they could not afford or use',
                returned_after_3d: 'came back after 3+ days away'
            }
        },
        {
            id: 'splitup',
            name: 'Splitup',
            project: 157041,
            // PostHog crash tracking (errorTrackingConfig in the app's PostHog setup). Flip to true once it ships.
            crashTracking: false,
            color: '#22c55e',
            about: 'Expense splitting app for groups and friends, with settle-up nudges and PDF/Excel export.',
            events: {
                install: ['Application Installed'],
                open: ['Application Opened'],
                signup: ['google_login_attempt', 'apple_login_attempt'],
                paywall: ['show_paywall', 'paywall_impression'],
                paywallClose: ['paywall_close', 'paywall_cancel'],
                purchaseStart: [],
                purchaseDone: ['rc_non_subscription_purchase_event', 'rc_initial_purchase_event'],
                purchaseCancel: [],
                purchaseFail: [],
                restore: [],
                onboarding: ['create_group', 'invite_step_shown', 'add_expense', 'settle_payment'],
                core: ['add_expense', 'edit_expense', 'settle_payment', 'add_payment', 'create_group', 'join_group',
                    'export_pdf', 'export_excel', 'voice_expense_started', 'switch_group'],
                errors: ['$exception'],
                friction: ['voice_expense_failed', 'voice_expense_no_match'],
                rage: ['$rageclick'],
                growth: ['invite_shared', 'join_group', 'invite_banner_tapped', 'review_prompt_requested',
                    'notification_app_open', '$push_notification_opened', 'settle_nudge_tapped'],
                ads: null
            },
            glossary: {
                show_paywall: 'paywall opened',
                paywall_impression: 'paywall rendered (RevenueCat)',
                settle_nudge_shown: 'nudge to settle a balance shown',
                settle_payment: 'recorded a settlement between members',
                invite_step_shown: 'invite-friends step shown after creating a group',
                claim_member: 'joined user claimed a placeholder member'
            }
        },
        {
            id: 'nasab',
            name: 'Nasab',
            project: 518192,
            // PostHog crash tracking (errorTrackingConfig in the app's PostHog setup). Flip to true once it ships.
            crashTracking: false,
            color: '#a78bfa',
            about: 'Family tree app for Muslim families: build a shared tree, add members and memories, invite relatives. Has a permanent free tier.',
            events: {
                install: ['Application Installed'],
                open: ['Application Opened'],
                signup: ['sign_up_completed'],
                paywall: ['paywall_shown', 'paywall_impression', 'heritage_gate_shown'],
                paywallClose: ['paywall_dismissed', 'paywall_close', 'paywall_cancel'],
                purchaseStart: ['heritage_gate_cta_tapped'],
                purchaseDone: ['paywall_purchase_completed', 'rc_non_subscription_purchase_event', 'rc_initial_purchase_event'],
                purchaseCancel: [],
                purchaseFail: [],
                restore: [],
                onboarding: ['onboarding_cta_tapped', 'onboarding_step_completed', 'family_created', 'member_added',
                    'aha_reached'],
                core: ['member_added', 'family_created', 'memory_added', 'saved_tree_created', 'invite_sent',
                    'invite_accepted', 'wish_card_shared', 'saved_tree_opened'],
                errors: ['$exception', 'uncaught_error'],
                friction: ['error_toast_shown', 'onboarding_step_failed', 'saved_tree_limit_hit'],
                rage: ['$rageclick'],
                growth: ['invite_sent', 'invite_accepted', 'wish_card_shared', '$push_notification_opened'],
                ads: null
            },
            glossary: {
                heritage_gate_shown: 'premium (heritage) feature gate shown',
                heritage_gate_cta_tapped: 'tapped upgrade on the heritage gate',
                family_created: 'created a family tree',
                member_added: 'added a person to a tree',
                aha_reached: 'reached the aha moment (tree with enough members)',
                saved_tree_limit_hit: 'hit the free saved-tree limit'
            }
        },
        {
            id: 'misbaha',
            name: 'Misbaha',
            project: 329764,
            // PostHog crash tracking (errorTrackingConfig in the app's PostHog setup). Flip to true once it ships.
            crashTracking: false,
            color: '#d4a64a',
            about: 'Premium digital tasbih counter with custom tasbihs, targets, reminders and stats.',
            events: {
                install: ['Application Installed'],
                open: ['Application Opened'],
                signup: ['user_signed_in'],
                paywall: ['paywall_viewed'],
                paywallClose: ['paywall_closed'],
                purchaseStart: ['on_purchase_start'],
                purchaseDone: ['on_purchase_complete'],
                purchaseCancel: ['on_purchase_cancelled'],
                purchaseFail: ['on_purchase_failed'],
                restore: ['on_purchase_restore'],
                onboarding: ['onboarding_tasbih_shown', 'onboarding_tasbih_step', 'tasbih_created', 'tasbih_target_reached',
                    'tasbih_save'],
                core: ['tasbih_target_reached', 'tasbih_reset', 'tasbih_save', 'tasbih_created', 'tasbih_edited',
                    'reminder_enabled', 'stats_shared', 'tasbih_background_applied', 'watch_session'],
                errors: ['$exception'],
                friction: ['on_purchase_failed', 'paywall_products_retry', 'purchase_recovery_shown'],
                rage: ['$rageclick'],
                growth: ['stats_shared', 'review_prompt_requested', 'reminder_opened', 'reminder_enabled'],
                ads: null
            },
            glossary: {
                tasbih_target_reached: 'finished a full count (hit the target)',
                tasbih_reset: 'reset a counter',
                paywall_viewed: 'Prime paywall shown',
                on_purchase_start: 'tapped buy on the paywall',
                on_purchase_complete: 'purchase went through',
                reminder_prompt_shown: 'asked to turn on daily reminders'
            }
        },
        {
            id: 'mydeen',
            name: 'My Deen',
            project: 123458,
            // PostHog crash tracking (errorTrackingConfig in the app's PostHog setup). Flip to true once it ships.
            crashTracking: true,
            color: '#38bdf8',
            about: 'Namaz and amal tracker: daily prayer check-ins, pending (qaza) prayers, habits, tasbih and achievements.',
            events: {
                install: ['Application Installed'],
                open: ['Application Opened'],
                signup: ['google_login_attempt', 'apple_login_attempt'],
                paywall: ['show_paywall'],
                paywallClose: [],
                purchaseStart: [],
                purchaseDone: ['rc_non_subscription_purchase_event', 'rc_initial_purchase_event'],
                purchaseCancel: [],
                purchaseFail: [],
                restore: [],
                onboarding: ['initial_location', 'namaz_checkin_tap', 'amal_created', 'claim_achievement'],
                core: ['namaz_checkin_tap', 'amal_checkin_tap', 'pending_namaz_checkin_tap', 'amal_created',
                    'tasbih_tap', 'achievements_tap', 'hijri_calendar_tap'],
                errors: ['$exception'],
                friction: ['checkin_queued_offline'],
                rage: ['$rageclick'],
                growth: ['notification_app_open', '$push_notification_opened'],
                ads: null
            },
            glossary: {
                namaz_checkin_tap: 'checked in a prayer',
                amal_checkin_tap: 'checked in a good deed / habit',
                pending_namaz_checkin_tap: 'made up a pending (qaza) prayer',
                paywall_result: 'paywall closed with a result (bought or not)'
            }
        }
    ];

    var api = { HOST: HOST, APPS: APPS };
    root.ANALYTICS_APPS = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
