package domain

import (
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	LearningItemKindRecall  = "recall"
	LearningItemKindFeynman = "feynman"
	LearningItemKindCompare = "compare"
	LearningItemKindApply   = "apply"

	LearningStateNew        = "new"
	LearningStateLearning   = "learning"
	LearningStateReview     = "review"
	LearningStateRelearning = "relearning"

	LearningRatingAgain = 1
	LearningRatingHard  = 2
	LearningRatingGood  = 3
	LearningRatingEasy  = 4

	LearningErrorRetrievalSlip  = "retrieval_slip"
	LearningErrorConceptualGap  = "conceptual_gap"
	LearningErrorApplicationGap = "application_gap"
	LearningErrorCareless       = "careless"

	MaxLearningConceptTitleRunes = 160
	MaxLearningPromptRunes       = 1200
	MaxLearningKeyPoints         = 8
	MaxLearningKeyPointRunes     = 240
	MaxLearningResponseRunes     = 4000
)

// Default FSRS-5 parameter vector (19 weights) with standard target retention 0.90.
var defaultFSRSWeights = [19]float64{
	0.40255, 1.18385, 3.173, 15.69105,
	7.1949, 0.5345, 1.4604, 0.0046,
	1.54575, 0.1192, 1.01925, 1.9395,
	0.11, 0.29605, 2.2698, 0.2315,
	2.9898, 0.51655, 0.6621,
}

const (
	fsrsDecay           = -0.5
	fsrsFactor          = 19.0 / 81.0
	fsrsTargetRetention = 0.90
	fsrsMaxIntervalDays = 3650.0
)

type LearningItem struct {
	ID                string   `json:"id"`
	WorkspaceID       string   `json:"workspaceId,omitempty"`
	NoteID            string   `json:"noteId"`
	NoteTitle         string   `json:"noteTitle,omitempty"`
	BlockID           string   `json:"blockId,omitempty"`
	HighlightID       string   `json:"highlightId,omitempty"`
	ConceptTitle      string   `json:"conceptTitle"`
	PromptText        string   `json:"promptText"`
	ExpectedKeyPoints []string `json:"expectedKeyPoints"`
	ItemKind          string   `json:"itemKind"`
	State             string   `json:"state"`
	Stability         float64  `json:"stability"`
	Difficulty        float64  `json:"difficulty"`
	ElapsedDays       float64  `json:"elapsedDays"`
	ScheduledDays     float64  `json:"scheduledDays"`
	Reps              int      `json:"reps"`
	Lapses            int      `json:"lapses"`
	DueAt             string   `json:"dueAt"`
	LastReviewAt      string   `json:"lastReviewAt,omitempty"`
	DeadlineAt        string   `json:"deadlineAt,omitempty"`
	Suspended         bool     `json:"suspended"`
	CreatedAt         string   `json:"createdAt"`
	UpdatedAt         string   `json:"updatedAt"`
	// Derived read-time fields for UI & adaptive study ordering.
	Retrievability float64 `json:"retrievability"`
	IsDue          bool    `json:"isDue"`
}

type LearningReviewLog struct {
	ID                string  `json:"id"`
	ItemID            string  `json:"itemId"`
	Rating            int     `json:"rating"`
	ErrorKind         string  `json:"errorKind,omitempty"`
	LearnerResponse   string  `json:"learnerResponse,omitempty"`
	AIFeedbackSummary string  `json:"aiFeedbackSummary,omitempty"`
	ConversationID    string  `json:"conversationId,omitempty"`
	StabilityBefore   float64 `json:"stabilityBefore"`
	StabilityAfter    float64 `json:"stabilityAfter"`
	DifficultyAfter   float64 `json:"difficultyAfter"`
	ReviewedAt        string  `json:"reviewedAt"`
}

type LearningPrerequisiteHint struct {
	NoteID string `json:"noteId"`
	Title  string `json:"title"`
}

type LearningOverviewStats struct {
	Total    int `json:"total"`
	Due      int `json:"due"`
	Weak     int `json:"weak"`
	Mastered int `json:"mastered"`
	Lapsed   int `json:"lapsed"`
}

type CreateLearningItemRequest struct {
	WorkspaceID       string   `json:"workspaceId,omitempty"`
	NoteID            string   `json:"noteId"`
	BlockID           string   `json:"blockId,omitempty"`
	HighlightID       string   `json:"highlightId,omitempty"`
	ConceptTitle      string   `json:"conceptTitle"`
	PromptText        string   `json:"promptText"`
	ExpectedKeyPoints []string `json:"expectedKeyPoints,omitempty"`
	ItemKind          string   `json:"itemKind,omitempty"`
	DeadlineAt        string   `json:"deadlineAt,omitempty"`
}

type UpdateLearningItemRequest struct {
	ConceptTitle      *string   `json:"conceptTitle,omitempty"`
	PromptText        *string   `json:"promptText,omitempty"`
	ExpectedKeyPoints *[]string `json:"expectedKeyPoints,omitempty"`
	ItemKind          *string   `json:"itemKind,omitempty"`
	DeadlineAt        *string   `json:"deadlineAt,omitempty"`
	Suspended         *bool     `json:"suspended,omitempty"`
}

type ListLearningItemsFilter struct {
	WorkspaceID      string
	NoteID           string
	DueOnly          bool
	IncludeSuspended bool
	Limit            int
}

type SubmitLearningReviewRequest struct {
	Rating            int    `json:"rating"`
	ErrorKind         string `json:"errorKind,omitempty"`
	LearnerResponse   string `json:"learnerResponse,omitempty"`
	AIFeedbackSummary string `json:"aiFeedbackSummary,omitempty"`
	ConversationID    string `json:"conversationId,omitempty"`
}

type SubmitLearningReviewResponse struct {
	Item                 LearningItem               `json:"item"`
	Log                  LearningReviewLog          `json:"log"`
	RecommendedPrereqs   []LearningPrerequisiteHint `json:"recommendedPrereqs,omitempty"`
	PropagatedDependents int                        `json:"propagatedDependents,omitempty"`
}

// LearningContextForPrompt carries compact learner mastery, recent misconceptions,
// and linked prerequisite hints into stateful AI learning modes (/mentor, /quiz, /check, /path).
type LearningContextForPrompt struct {
	Stats             LearningOverviewStats
	DueConcepts       []string
	WeakConcepts      []string
	MasteredConcepts  []string
	RecentErrors      []string
	PrerequisiteHints []LearningPrerequisiteHint
}

func ValidLearningItemKind(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case LearningItemKindRecall, LearningItemKindFeynman, LearningItemKindCompare, LearningItemKindApply:
		return true
	default:
		return false
	}
}

func ValidLearningErrorKind(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "", LearningErrorRetrievalSlip, LearningErrorConceptualGap, LearningErrorApplicationGap, LearningErrorCareless:
		return true
	default:
		return false
	}
}

func ValidateCreateLearningItemRequest(req CreateLearningItemRequest) (CreateLearningItemRequest, error) {
	req.NoteID = strings.TrimSpace(req.NoteID)
	if !ValidID(req.NoteID, MaxNoteIDLength) {
		return CreateLearningItemRequest{}, ErrAIInvalid
	}
	req.WorkspaceID = strings.TrimSpace(req.WorkspaceID)
	if req.WorkspaceID != "" && !ValidID(req.WorkspaceID, MaxIDLength) {
		return CreateLearningItemRequest{}, ErrAIInvalid
	}
	req.BlockID = strings.TrimSpace(req.BlockID)
	req.HighlightID = strings.TrimSpace(req.HighlightID)

	req.ConceptTitle = strings.TrimSpace(req.ConceptTitle)
	if req.ConceptTitle == "" || utf8.RuneCountInString(req.ConceptTitle) > MaxLearningConceptTitleRunes || strings.ContainsRune(req.ConceptTitle, 0) {
		return CreateLearningItemRequest{}, ErrAIInvalid
	}
	req.PromptText = strings.TrimSpace(req.PromptText)
	if req.PromptText == "" || utf8.RuneCountInString(req.PromptText) > MaxLearningPromptRunes || strings.ContainsRune(req.PromptText, 0) {
		return CreateLearningItemRequest{}, ErrAIInvalid
	}
	req.ItemKind = strings.ToLower(strings.TrimSpace(req.ItemKind))
	if req.ItemKind == "" {
		req.ItemKind = LearningItemKindRecall
	}
	if !ValidLearningItemKind(req.ItemKind) {
		return CreateLearningItemRequest{}, ErrAIInvalid
	}

	cleanedPoints := make([]string, 0, min(len(req.ExpectedKeyPoints), MaxLearningKeyPoints))
	for _, pt := range req.ExpectedKeyPoints {
		p := strings.TrimSpace(pt)
		if p == "" {
			continue
		}
		if strings.ContainsRune(p, 0) {
			return CreateLearningItemRequest{}, ErrAIInvalid
		}
		cleanedPoints = append(cleanedPoints, TruncateRunes(p, MaxLearningKeyPointRunes))
		if len(cleanedPoints) >= MaxLearningKeyPoints {
			break
		}
	}
	req.ExpectedKeyPoints = cleanedPoints

	req.DeadlineAt = strings.TrimSpace(req.DeadlineAt)
	if req.DeadlineAt != "" {
		if _, err := parseLearningTimestamp(req.DeadlineAt); err != nil {
			return CreateLearningItemRequest{}, ErrAIInvalid
		}
	}
	return req, nil
}

func ValidateUpdateLearningItemRequest(req UpdateLearningItemRequest) (UpdateLearningItemRequest, error) {
	if req.ConceptTitle == nil && req.PromptText == nil && req.ExpectedKeyPoints == nil && req.ItemKind == nil && req.DeadlineAt == nil && req.Suspended == nil {
		return UpdateLearningItemRequest{}, ErrAIInvalid
	}
	if req.ConceptTitle != nil {
		t := strings.TrimSpace(*req.ConceptTitle)
		if t == "" || utf8.RuneCountInString(t) > MaxLearningConceptTitleRunes || strings.ContainsRune(t, 0) {
			return UpdateLearningItemRequest{}, ErrAIInvalid
		}
		req.ConceptTitle = &t
	}
	if req.PromptText != nil {
		p := strings.TrimSpace(*req.PromptText)
		if p == "" || utf8.RuneCountInString(p) > MaxLearningPromptRunes || strings.ContainsRune(p, 0) {
			return UpdateLearningItemRequest{}, ErrAIInvalid
		}
		req.PromptText = &p
	}
	if req.ItemKind != nil {
		k := strings.ToLower(strings.TrimSpace(*req.ItemKind))
		if !ValidLearningItemKind(k) {
			return UpdateLearningItemRequest{}, ErrAIInvalid
		}
		req.ItemKind = &k
	}
	if req.DeadlineAt != nil {
		d := strings.TrimSpace(*req.DeadlineAt)
		if d != "" {
			if _, err := parseLearningTimestamp(d); err != nil {
				return UpdateLearningItemRequest{}, ErrAIInvalid
			}
		}
		req.DeadlineAt = &d
	}
	if req.ExpectedKeyPoints != nil {
		cleaned := make([]string, 0, min(len(*req.ExpectedKeyPoints), MaxLearningKeyPoints))
		for _, pt := range *req.ExpectedKeyPoints {
			p := strings.TrimSpace(pt)
			if p == "" {
				continue
			}
			if strings.ContainsRune(p, 0) {
				return UpdateLearningItemRequest{}, ErrAIInvalid
			}
			cleaned = append(cleaned, TruncateRunes(p, MaxLearningKeyPointRunes))
			if len(cleaned) >= MaxLearningKeyPoints {
				break
			}
		}
		req.ExpectedKeyPoints = &cleaned
	}
	return req, nil
}

func ValidateSubmitLearningReviewRequest(req SubmitLearningReviewRequest) (SubmitLearningReviewRequest, error) {
	if req.Rating < LearningRatingAgain || req.Rating > LearningRatingEasy {
		return SubmitLearningReviewRequest{}, ErrAIInvalid
	}
	req.ErrorKind = strings.ToLower(strings.TrimSpace(req.ErrorKind))
	if !ValidLearningErrorKind(req.ErrorKind) {
		return SubmitLearningReviewRequest{}, ErrAIInvalid
	}
	req.LearnerResponse = TruncateRunes(strings.TrimSpace(req.LearnerResponse), MaxLearningResponseRunes)
	req.AIFeedbackSummary = TruncateRunes(strings.TrimSpace(req.AIFeedbackSummary), 600)
	req.ConversationID = strings.TrimSpace(req.ConversationID)
	return req, nil
}

func parseLearningTimestamp(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, fmt.Errorf("empty timestamp")
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t.UTC(), nil
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.UTC(), nil
	}
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		return time.Date(t.Year(), t.Month(), t.Day(), 23, 59, 0, 0, time.UTC), nil
	}
	return time.Time{}, fmt.Errorf("invalid timestamp %q", raw)
}

// ComputeFSRSRetrievability evaluates the FSRS-5 power-law forgetting curve R(t, S) in [0, 1].
func ComputeFSRSRetrievability(elapsedDays, stability float64) float64 {
	if stability <= 0 {
		return 0
	}
	if elapsedDays <= 0 {
		return 1.0
	}
	r := math.Pow(1.0+fsrsFactor*(elapsedDays/stability), fsrsDecay)
	if math.IsNaN(r) || math.IsInf(r, 0) {
		return 0
	}
	return clampFloat(r, 0, 1)
}

// ComputeItemRetrievability computes current predicted retrievability and due state at time now.
func ComputeItemRetrievability(item LearningItem, now time.Time) (retrievability float64, isDue bool) {
	if item.DueAt != "" {
		if due, err := parseLearningTimestamp(item.DueAt); err == nil {
			isDue = !now.Before(due)
		}
	} else {
		isDue = true
	}
	if item.State == LearningStateNew || item.Stability <= 0 || item.LastReviewAt == "" {
		return 0, isDue
	}
	lastRev, err := parseLearningTimestamp(item.LastReviewAt)
	if err != nil {
		return 0, isDue
	}
	elapsed := max(0.0, now.Sub(lastRev).Hours()/24.0)
	return ComputeFSRSRetrievability(elapsed, item.Stability), isDue
}

// FSRSResult holds the updated FSRS-5/6 scheduling state after a single review rating.
type FSRSResult struct {
	State         string
	Stability     float64
	Difficulty    float64
	ElapsedDays   float64
	ScheduledDays float64
	Reps          int
	Lapses        int
	DueAt         time.Time
}

// ScheduleFSRS advances a LearningItem's memory state using FSRS-5/6 equations with
// optional exam/deadline clipping so cards are never scheduled past an active deadline.
func ScheduleFSRS(item LearningItem, rating int, now time.Time) FSRSResult {
	now = now.UTC()
	w := defaultFSRSWeights
	rating = clampInt(rating, LearningRatingAgain, LearningRatingEasy)

	elapsedDays := 0.0
	if item.LastReviewAt != "" {
		if lastRev, err := parseLearningTimestamp(item.LastReviewAt); err == nil {
			elapsedDays = max(0.0, now.Sub(lastRev).Hours()/24.0)
		}
	}

	var nextState string
	var nextS, nextD float64
	nextReps := item.Reps + 1
	nextLapses := item.Lapses

	if item.State == "" || item.State == LearningStateNew || item.Stability <= 0 {
		nextS = fsrsInitStability(rating, w)
		nextD = fsrsInitDifficulty(rating, w)
		if rating == LearningRatingAgain {
			nextState = LearningStateLearning
			nextLapses++
		} else if rating == LearningRatingHard {
			nextState = LearningStateLearning
		} else {
			nextState = LearningStateReview
		}
	} else {
		r := ComputeFSRSRetrievability(elapsedDays, item.Stability)
		nextD = fsrsNextDifficulty(item.Difficulty, rating, w)
		if rating == LearningRatingAgain {
			nextS = fsrsForgetStability(nextD, item.Stability, r, w)
			nextState = LearningStateRelearning
			nextLapses++
		} else {
			nextS = fsrsRecallStability(nextD, item.Stability, r, rating, w)
			nextState = LearningStateReview
		}
	}

	nextS = clampFloat(nextS, 0.1, fsrsMaxIntervalDays)
	nextD = clampFloat(nextD, 1.0, 10.0)

	var scheduledDays float64
	var dueAt time.Time
	switch {
	case rating == LearningRatingAgain:
		// Short relearning step (10 minutes) so the user retries quickly.
		scheduledDays = 10.0 / (24.0 * 60.0)
		dueAt = now.Add(10 * time.Minute)
	case nextState == LearningStateLearning && rating == LearningRatingHard:
		scheduledDays = 0.5
		dueAt = now.Add(12 * time.Hour)
	default:
		interval := fsrsNextIntervalDays(nextS, fsrsTargetRetention)
		if interval < 1.0 {
			interval = 1.0
		}
		scheduledDays = math.Round(interval)
		dueAt = now.Add(time.Duration(scheduledDays) * 24 * time.Hour)
	}

	// Deadline / Exam clipping: never schedule past an active future deadline.
	if item.DeadlineAt != "" {
		if deadline, err := parseLearningTimestamp(item.DeadlineAt); err == nil && deadline.After(now) {
			daysUntilDeadline := deadline.Sub(now).Hours() / 24.0
			if dueAt.After(deadline) {
				// Place final pre-exam check at 70% of remaining time (at least 1 hour before deadline).
				clippedHours := math.Max(1.0, daysUntilDeadline*24.0*0.7)
				clippedDue := now.Add(time.Duration(clippedHours * float64(time.Hour)))
				if clippedDue.After(deadline) {
					clippedDue = deadline
				}
				dueAt = clippedDue
				scheduledDays = max(0.01, dueAt.Sub(now).Hours()/24.0)
			}
		}
	}

	return FSRSResult{
		State:         nextState,
		Stability:     round4(nextS),
		Difficulty:    round4(nextD),
		ElapsedDays:   round4(elapsedDays),
		ScheduledDays: round4(scheduledDays),
		Reps:          nextReps,
		Lapses:        nextLapses,
		DueAt:         dueAt,
	}
}

func fsrsInitStability(rating int, w [19]float64) float64 {
	return max(0.1, w[rating-1])
}

func fsrsInitDifficulty(rating int, w [19]float64) float64 {
	d := w[4] - math.Exp(w[5]*float64(rating-1)) + 1.0
	return clampFloat(d, 1.0, 10.0)
}

func fsrsNextDifficulty(d float64, rating int, w [19]float64) float64 {
	delta := -w[6] * float64(rating-3)
	// Linear damping near extremes + mean reversion toward D0(Easy).
	dNext := d + delta*(10.0-d)/9.0
	d0Easy := fsrsInitDifficulty(LearningRatingEasy, w)
	reverted := w[7]*d0Easy + (1.0-w[7])*dNext
	return clampFloat(reverted, 1.0, 10.0)
}

func fsrsRecallStability(d, s, r float64, rating int, w [19]float64) float64 {
	hardPenalty := 1.0
	if rating == LearningRatingHard {
		hardPenalty = w[15]
	}
	easyBonus := 1.0
	if rating == LearningRatingEasy {
		easyBonus = w[16]
	}
	gain := math.Exp(w[8]) *
		(11.0 - d) *
		math.Pow(s, -w[9]) *
		(math.Exp((1.0-r)*w[10]) - 1.0) *
		hardPenalty *
		easyBonus
	return max(0.1, s*(1.0+gain))
}

func fsrsForgetStability(d, s, r float64, w [19]float64) float64 {
	sf := w[11] *
		math.Pow(d, -w[12]) *
		(math.Pow(s+1.0, w[13]) - 1.0) *
		math.Exp((1.0-r)*w[14])
	return clampFloat(sf, 0.1, s)
}

func fsrsNextIntervalDays(s, retention float64) float64 {
	interval := (s / fsrsFactor) * (math.Pow(retention, 1.0/fsrsDecay) - 1.0)
	return clampFloat(interval, 1.0, fsrsMaxIntervalDays)
}

// FormatLearningContextForPrompt renders learner mastery, recent errors, and linked
// prerequisite cards concisely for stateful /mentor, /quiz, /check, and /path prompts.
func FormatLearningContextForPrompt(lc *LearningContextForPrompt) string {
	if lc == nil || (lc.Stats.Total == 0 && len(lc.RecentErrors) == 0 && len(lc.PrerequisiteHints) == 0) {
		return ""
	}
	var parts []string
	if lc.Stats.Total > 0 {
		parts = append(parts, fmt.Sprintf(
			"Learner mastery in scope: %d tracked concepts (%d due, %d weak/lapsed, %d mastered).",
			lc.Stats.Total, lc.Stats.Due, lc.Stats.Weak, lc.Stats.Mastered,
		))
	}
	if len(lc.WeakConcepts) > 0 {
		parts = append(parts, "Weak or lapsed concepts needing reinforcement: "+strings.Join(lc.WeakConcepts, "; "))
	}
	if len(lc.DueConcepts) > 0 {
		parts = append(parts, "Concepts currently due for active recall: "+strings.Join(lc.DueConcepts, "; "))
	}
	if len(lc.MasteredConcepts) > 0 {
		parts = append(parts, "Already mastered concepts (can build upon): "+strings.Join(lc.MasteredConcepts, "; "))
	}
	if len(lc.RecentErrors) > 0 {
		parts = append(parts, "Recent learner misconceptions/lapses: "+strings.Join(lc.RecentErrors, " | "))
	}
	if len(lc.PrerequisiteHints) > 0 {
		titles := make([]string, 0, len(lc.PrerequisiteHints))
		for _, p := range lc.PrerequisiteHints {
			if p.Title != "" {
				titles = append(titles, p.Title)
			}
		}
		if len(titles) > 0 {
			parts = append(parts, "Linked prerequisite Cards to revisit on conceptual gaps: "+strings.Join(titles, ", "))
		}
	}
	return strings.Join(parts, "\n")
}

func clampFloat(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}
