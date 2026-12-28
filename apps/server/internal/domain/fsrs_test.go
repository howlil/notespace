package domain

import (
	"testing"
	"time"
)

func TestScheduleFSRS_TransitionsAndMonotonicIntervals(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	base := LearningItem{
		ID:           "lrn_1",
		NoteID:       "note_1",
		ConceptTitle: "SQLite WAL",
		PromptText:   "How does WAL checkpoint work?",
		ItemKind:     LearningItemKindRecall,
		State:        LearningStateNew,
		Difficulty:   5.0,
		DueAt:        now.Format(time.RFC3339Nano),
	}

	rAgain := ScheduleFSRS(base, LearningRatingAgain, now)
	rHard := ScheduleFSRS(base, LearningRatingHard, now)
	rGood := ScheduleFSRS(base, LearningRatingGood, now)
	rEasy := ScheduleFSRS(base, LearningRatingEasy, now)

	if rAgain.State != LearningStateLearning || rAgain.Lapses != 1 {
		t.Fatalf("expected Again on new card -> learning + 1 lapse, got %+v", rAgain)
	}
	if rGood.State != LearningStateReview || rEasy.State != LearningStateReview {
		t.Fatalf("expected Good/Easy on new card -> review, got good=%+v easy=%+v", rGood, rEasy)
	}
	if !(rAgain.ScheduledDays < rHard.ScheduledDays && rHard.ScheduledDays < rGood.ScheduledDays && rGood.ScheduledDays < rEasy.ScheduledDays) {
		t.Fatalf("expected strictly monotonic intervals Again < Hard < Good < Easy, got again=%.4f hard=%.4f good=%.4f easy=%.4f",
			rAgain.ScheduledDays, rHard.ScheduledDays, rGood.ScheduledDays, rEasy.ScheduledDays)
	}

	// Advance into review state and verify subsequent Good increases stability, while Again transitions to relearning.
	reviewCard := base
	reviewCard.State = rGood.State
	reviewCard.Stability = rGood.Stability
	reviewCard.Difficulty = rGood.Difficulty
	reviewCard.Reps = rGood.Reps
	reviewCard.LastReviewAt = now.Format(time.RFC3339Nano)
	reviewCard.DueAt = rGood.DueAt.Format(time.RFC3339Nano)

	later := rGood.DueAt
	rGood2 := ScheduleFSRS(reviewCard, LearningRatingGood, later)
	if rGood2.Stability <= reviewCard.Stability {
		t.Fatalf("expected stability growth on Good review, before=%.4f after=%.4f", reviewCard.Stability, rGood2.Stability)
	}

	rLapse := ScheduleFSRS(reviewCard, LearningRatingAgain, later)
	if rLapse.State != LearningStateRelearning || rLapse.Lapses != 1 || rLapse.Stability > reviewCard.Stability {
		t.Fatalf("expected Again on review card -> relearning with lower stability, got %+v", rLapse)
	}
}

func TestScheduleFSRS_DeadlineClipping(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	deadline := now.Add(48 * time.Hour)
	card := LearningItem{
		ID:           "lrn_exam",
		NoteID:       "note_1",
		ConceptTitle: "Raft Consensus",
		PromptText:   "Explain leader election term invariant.",
		State:        LearningStateReview,
		Stability:    20.0,
		Difficulty:   4.0,
		Reps:         4,
		LastReviewAt: now.Add(-10 * 24 * time.Hour).Format(time.RFC3339Nano),
		DeadlineAt:   deadline.Format(time.RFC3339),
	}

	sched := ScheduleFSRS(card, LearningRatingEasy, now)
	if sched.DueAt.After(deadline) {
		t.Fatalf("expected deadline clipping to keep dueAt (%s) <= deadline (%s)", sched.DueAt, deadline)
	}
}

func TestComputeFSRSRetrievabilityDecay(t *testing.T) {
	r0 := ComputeFSRSRetrievability(0, 10)
	r5 := ComputeFSRSRetrievability(5, 10)
	r10 := ComputeFSRSRetrievability(10, 10)
	r30 := ComputeFSRSRetrievability(30, 10)
	if !(r0 == 1.0 && r0 > r5 && r5 > r10 && r10 > r30 && r30 > 0) {
		t.Fatalf("expected monotonic retrievability decay, got r0=%.4f r5=%.4f r10=%.4f r30=%.4f", r0, r5, r10, r30)
	}
	if r10 < 0.89 || r10 > 0.91 {
		t.Fatalf("at elapsed == stability, FSRS-5 retrievability should be ~0.90, got %.4f", r10)
	}
}
