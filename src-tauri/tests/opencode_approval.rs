#[path = "../src/opencode_approval.rs"]
mod approval;

use approval::{PendingWrites, WriteOperation};
use std::time::Duration;

#[test]
fn approval_matches_the_exact_pending_operation_and_turn() {
    let broker = PendingWrites::default();
    let (preview, decision) = broker
        .request(
            3,
            WriteOperation::CopyText {
                text: "original".into(),
            },
        )
        .unwrap();
    assert!(!broker.reply(4, &preview.id, true));
    assert!(broker.reply(3, &preview.id, true));
    assert!(!broker.reply(3, &preview.id, true));
    let approved = decision.wait(Duration::from_secs(1)).unwrap();
    assert_eq!(
        approved,
        WriteOperation::CopyText {
            text: "original".into()
        }
    );
}

#[test]
fn denial_and_cancellation_do_not_approve_a_write() {
    let broker = PendingWrites::default();
    let (preview, decision) = broker
        .request(
            3,
            WriteOperation::CopyText {
                text: "first".into(),
            },
        )
        .unwrap();
    assert!(broker.reply(3, &preview.id, false));
    assert!(decision.wait(Duration::from_secs(1)).is_err());

    let (preview, decision) = broker
        .request(
            4,
            WriteOperation::CopyText {
                text: "second".into(),
            },
        )
        .unwrap();
    broker.cancel_turn(4);
    assert!(!broker.reply(4, &preview.id, true));
    assert!(decision.wait(Duration::from_secs(1)).is_err());
}

#[test]
fn a_timed_out_request_cannot_later_be_approved() {
    let broker = PendingWrites::default();
    let (preview, decision) = broker
        .request(
            3,
            WriteOperation::CopyText {
                text: "stale".into(),
            },
        )
        .unwrap();
    assert!(decision.wait(Duration::ZERO).is_err());
    assert!(!broker.reply(3, &preview.id, true));
}
