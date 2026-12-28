package domain

import (
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	AIMemoryTierEpisodic   = "episodic"
	AIMemoryTierSemantic   = "semantic"
	AIMemoryTierProcedural = "procedural"

	AIMemoryScopeGlobal    = "global"
	AIMemoryScopeWorkspace = "workspace"
	AIMemoryScopeNote      = "note"

	AIMemoryStatusActive     = "active"
	AIMemoryStatusSuperseded = "superseded"
	AIMemoryStatusRetracted  = "retracted"

	MaxAIMemoryContentRunes = 600
	MaxAIMemorySubjectRunes = 120

	CompactionRecentKeepMsgs = 6
	CompactionTriggerMsgs    = 8
)

type AIMemory struct {
	ID                   string  `json:"id"`
	Tier                 string  `json:"tier"`
	ScopeKind            string  `json:"scopeKind"`
	ScopeID              string  `json:"scopeId,omitempty"`
	SubjectKey           string  `json:"subjectKey,omitempty"`
	Content              string  `json:"content"`
	Confidence           float64 `json:"confidence"`
	Importance           float64 `json:"importance"`
	Stability            float64 `json:"stability"`
	Pinned               bool    `json:"pinned"`
	Status               string  `json:"status"`
	SupersededBy         string  `json:"supersededBy,omitempty"`
	ValidFrom            string  `json:"validFrom"`
	ValidTo              string  `json:"validTo,omitempty"`
	SourceConversationID string  `json:"sourceConversationId,omitempty"`
	SourceMessageID      string  `json:"sourceMessageId,omitempty"`
	SourceNoteID         string  `json:"sourceNoteId,omitempty"`
	AccessCount          int     `json:"accessCount"`
	LastAccessedAt       string  `json:"lastAccessedAt,omitempty"`
	CreatedAt            string  `json:"createdAt"`
	UpdatedAt            string  `json:"updatedAt"`
}

type CreateAIMemoryRequest struct {
	Tier                 string  `json:"tier"`
	ScopeKind            string  `json:"scopeKind"`
	ScopeID              string  `json:"scopeId,omitempty"`
	SubjectKey           string  `json:"subjectKey,omitempty"`
	Content              string  `json:"content"`
	Confidence           float64 `json:"confidence,omitempty"`
	Importance           float64 `json:"importance,omitempty"`
	Pinned               bool    `json:"pinned,omitempty"`
	SourceConversationID string  `json:"sourceConversationId,omitempty"`
	SourceMessageID      string  `json:"sourceMessageId,omitempty"`
	SourceNoteID         string  `json:"sourceNoteId,omitempty"`
}

type UpdateAIMemoryRequest struct {
	Content    *string  `json:"content,omitempty"`
	SubjectKey *string  `json:"subjectKey,omitempty"`
	Tier       *string  `json:"tier,omitempty"`
	Pinned     *bool    `json:"pinned,omitempty"`
	Importance *float64 `json:"importance,omitempty"`
}

type ListAIMemoriesFilter struct {
	ScopeKind string
	ScopeID   string
	Tier      string
	Status    string
	Query     string
	Limit     int
}

type AIConversationSummaryPayload struct {
	Goal          string   `json:"goal,omitempty"`
	Decisions     []string `json:"decisions,omitempty"`
	Constraints   []string `json:"constraints,omitempty"`
	OpenQuestions []string `json:"openQuestions,omitempty"`
	KeyTopics     []string `json:"keyTopics,omitempty"`
}

type AIConversationSummary struct {
	ConversationID       string                       `json:"conversationId"`
	Payload              AIConversationSummaryPayload `json:"payload"`
	CoveredUpToMessageID string                       `json:"coveredUpToMessageId"`
	TokenEstimate        int                          `json:"tokenEstimate"`
	UpdatedAt            string                       `json:"updatedAt"`
}

func ValidAIMemoryTier(tier string) bool {
	switch strings.ToLower(strings.TrimSpace(tier)) {
	case AIMemoryTierEpisodic, AIMemoryTierSemantic, AIMemoryTierProcedural:
		return true
	default:
		return false
	}
}

func ValidAIMemoryScopeKind(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case AIMemoryScopeGlobal, AIMemoryScopeWorkspace, AIMemoryScopeNote:
		return true
	default:
		return false
	}
}

func ValidAIMemoryStatus(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case AIMemoryStatusActive, AIMemoryStatusSuperseded, AIMemoryStatusRetracted:
		return true
	default:
		return false
	}
}

// NormalizeMemorySubjectKey canonicalizes an entity/topic key for deterministic
// bi-temporal contradiction detection (e.g., "Database Port" -> "database_port").
func NormalizeMemorySubjectKey(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return ""
	}
	var sb strings.Builder
	lastSep := true
	for _, r := range trimmed {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			sb.WriteRune(r)
			lastSep = false
		} else if !lastSep {
			sb.WriteByte('_')
			lastSep = true
		}
	}
	out := strings.Trim(sb.String(), "_")
	return TruncateRunes(out, MaxAIMemorySubjectRunes)
}

func deriveSubjectKeyFromContent(tier, content string) string {
	terms, _ := RetrievalQueryTerms(content)
	if len(terms) == 0 {
		return NormalizeMemorySubjectKey(tier)
	}
	take := min(4, len(terms))
	return NormalizeMemorySubjectKey(strings.Join(terms[:take], "_"))
}

func ValidateCreateAIMemoryRequest(req CreateAIMemoryRequest) (CreateAIMemoryRequest, error) {
	req.Tier = strings.ToLower(strings.TrimSpace(req.Tier))
	if req.Tier == "" {
		req.Tier = AIMemoryTierSemantic
	}
	if !ValidAIMemoryTier(req.Tier) {
		return CreateAIMemoryRequest{}, ErrAIInvalid
	}

	req.ScopeKind = strings.ToLower(strings.TrimSpace(req.ScopeKind))
	if req.ScopeKind == "" {
		req.ScopeKind = AIMemoryScopeGlobal
	}
	if !ValidAIMemoryScopeKind(req.ScopeKind) {
		return CreateAIMemoryRequest{}, ErrAIInvalid
	}

	req.ScopeID = strings.TrimSpace(req.ScopeID)
	switch req.ScopeKind {
	case AIMemoryScopeGlobal:
		req.ScopeID = ""
	case AIMemoryScopeWorkspace:
		if !ValidID(req.ScopeID, MaxIDLength) {
			return CreateAIMemoryRequest{}, ErrAIInvalid
		}
	case AIMemoryScopeNote:
		if !ValidID(req.ScopeID, MaxNoteIDLength) {
			return CreateAIMemoryRequest{}, ErrAIInvalid
		}
	}

	req.Content = strings.TrimSpace(req.Content)
	if req.Content == "" || utf8.RuneCountInString(req.Content) > MaxAIMemoryContentRunes || strings.ContainsRune(req.Content, 0) {
		return CreateAIMemoryRequest{}, ErrAIInvalid
	}

	req.SubjectKey = NormalizeMemorySubjectKey(req.SubjectKey)
	if req.SubjectKey == "" {
		req.SubjectKey = deriveSubjectKeyFromContent(req.Tier, req.Content)
	}
	if strings.ContainsRune(req.SubjectKey, 0) {
		return CreateAIMemoryRequest{}, ErrAIInvalid
	}

	if req.Confidence <= 0 {
		req.Confidence = 0.8
	} else if req.Confidence > 1.0 {
		req.Confidence = 1.0
	}
	if req.Importance <= 0 {
		req.Importance = 0.6
	} else if req.Importance > 1.0 {
		req.Importance = 1.0
	}

	req.SourceConversationID = strings.TrimSpace(req.SourceConversationID)
	req.SourceMessageID = strings.TrimSpace(req.SourceMessageID)
	req.SourceNoteID = strings.TrimSpace(req.SourceNoteID)
	return req, nil
}

func ValidateUpdateAIMemoryRequest(req UpdateAIMemoryRequest) (UpdateAIMemoryRequest, error) {
	if req.Content == nil && req.SubjectKey == nil && req.Tier == nil && req.Pinned == nil && req.Importance == nil {
		return UpdateAIMemoryRequest{}, ErrAIInvalid
	}
	if req.Content != nil {
		trimmed := strings.TrimSpace(*req.Content)
		if trimmed == "" || utf8.RuneCountInString(trimmed) > MaxAIMemoryContentRunes || strings.ContainsRune(trimmed, 0) {
			return UpdateAIMemoryRequest{}, ErrAIInvalid
		}
		req.Content = &trimmed
	}
	if req.SubjectKey != nil {
		norm := NormalizeMemorySubjectKey(*req.SubjectKey)
		req.SubjectKey = &norm
	}
	if req.Tier != nil {
		tier := strings.ToLower(strings.TrimSpace(*req.Tier))
		if !ValidAIMemoryTier(tier) {
			return UpdateAIMemoryRequest{}, ErrAIInvalid
		}
		req.Tier = &tier
	}
	if req.Importance != nil {
		imp := *req.Importance
		if imp < 0 || imp > 1 || math.IsNaN(imp) {
			return UpdateAIMemoryRequest{}, ErrAIInvalid
		}
	}
	return req, nil
}

// ScoreAIMemory combines retrieval relevance with stability-aware recency decay,
// importance, access reinforcement, and explicit user pinning.
func ScoreAIMemory(relevance float64, mem AIMemory, now time.Time) float64 {
	if relevance < 0 {
		relevance = 0
	} else if relevance > 1 {
		relevance = 1
	}

	refTimeStr := strings.TrimSpace(mem.LastAccessedAt)
	if refTimeStr == "" {
		refTimeStr = strings.TrimSpace(mem.UpdatedAt)
	}
	decay := 1.0
	if refTime, err := time.Parse(time.RFC3339, refTimeStr); err == nil {
		days := now.Sub(refTime).Hours() / 24.0
		if days > 0 {
			stability := mem.Stability
			if stability < 1.0 {
				stability = 1.0
			}
			decay = math.Exp(-days / (14.0 * stability))
		}
	}

	accessBoost := math.Min(0.25, math.Log1p(float64(max(0, mem.AccessCount)))*0.08)
	pinnedBoost := 0.0
	if mem.Pinned {
		pinnedBoost = 0.25
	}
	return 0.55*relevance + 0.18*decay + 0.17*mem.Importance + accessBoost + pinnedBoost
}

// CompactConversationHistory deterministically folds older turns beyond the recent
// verbatim window into a structured Working-Memory summary preserving goal, key decisions,
// constraints, open questions, and topics without adding synchronous LLM latency.
func CompactConversationHistory(
	conversationID string,
	existing *AIConversationSummary,
	messages []AIMessage,
) (summary AIConversationSummary, recentWindow []AIMessage, compacted bool) {
	if len(messages) == 0 {
		if existing != nil {
			return *existing, nil, false
		}
		return AIConversationSummary{ConversationID: conversationID}, nil, false
	}

	if len(messages) <= CompactionRecentKeepMsgs {
		if existing != nil {
			return *existing, messages, false
		}
		return AIConversationSummary{ConversationID: conversationID}, messages, false
	}

	cutoff := len(messages) - CompactionRecentKeepMsgs
	older := messages[:cutoff]
	recentWindow = messages[cutoff:]
	targetCoveredID := older[len(older)-1].ID

	// If existing summary already covers up to targetCoveredID, reuse it untouched (KV-cache friendly!).
	if existing != nil && existing.CoveredUpToMessageID == targetCoveredID && existing.CoveredUpToMessageID != "" {
		return *existing, recentWindow, false
	}

	// Only compact once enough turns exist or an existing summary needs advancing.
	if existing == nil && len(messages) < CompactionTriggerMsgs {
		return AIConversationSummary{ConversationID: conversationID}, messages, false
	}

	payload := AIConversationSummaryPayload{}
	startIdx := 0
	if existing != nil && existing.CoveredUpToMessageID != "" {
		payload = cloneSummaryPayload(existing.Payload)
		for i, m := range older {
			if m.ID == existing.CoveredUpToMessageID {
				startIdx = i + 1
				break
			}
		}
	}

	// Seed initial goal from earliest user turn if unset.
	if payload.Goal == "" {
		for _, m := range older {
			if m.Role == AIMessageRoleUser {
				g := TruncateRunes(strings.TrimSpace(m.ContentText), 180)
				if g != "" {
					payload.Goal = g
					break
				}
			}
		}
	}

	for _, m := range older[startIdx:] {
		clean := strings.TrimSpace(stripHistoryCitationLabels(m.ContentText))
		if clean == "" {
			continue
		}
		if m.Role == AIMessageRoleUser {
			if isConstraintOrPreferenceText(clean) {
				payload.Constraints = appendUniqueBounded(payload.Constraints, TruncateRunes(clean, 140), 5)
			}
			for _, term := range selectSalientTermsFromText(clean, 3) {
				payload.KeyTopics = appendUniqueBounded(payload.KeyTopics, term, 10)
			}
			continue
		}
		// Assistant message: keep verified claim takeaways and open missingInformation.
		if len(m.Structured.Claims) > 0 {
			firstClaim := TruncateRunes(strings.TrimSpace(m.Structured.Claims[0].Text), 160)
			if firstClaim != "" {
				payload.Decisions = appendUniqueBounded(payload.Decisions, firstClaim, 6)
			}
		} else if m.Status == AIStatusGeneral && len(m.Structured.GeneralClaims) > 0 {
			firstGC := TruncateRunes(strings.TrimSpace(m.Structured.GeneralClaims[0].Text), 160)
			if firstGC != "" {
				payload.Decisions = appendUniqueBounded(payload.Decisions, firstGC, 6)
			}
		}
		for _, gap := range m.Structured.MissingInformation {
			g := TruncateRunes(strings.TrimSpace(gap), 140)
			if g != "" {
				payload.OpenQuestions = appendUniqueBounded(payload.OpenQuestions, g, 4)
			}
		}
	}

	rendered := FormatConversationSummary(payload)
	summary = AIConversationSummary{
		ConversationID:       conversationID,
		Payload:              payload,
		CoveredUpToMessageID: targetCoveredID,
		TokenEstimate:        max(1, utf8.RuneCountInString(rendered)/4),
	}
	return summary, recentWindow, true
}

func FormatConversationSummary(p AIConversationSummaryPayload) string {
	var parts []string
	if strings.TrimSpace(p.Goal) != "" {
		parts = append(parts, "Session goal: "+strings.TrimSpace(p.Goal))
	}
	if len(p.KeyTopics) > 0 {
		parts = append(parts, "Key topics: "+strings.Join(p.KeyTopics, ", "))
	}
	if len(p.Constraints) > 0 {
		parts = append(parts, "Active constraints/preferences: "+strings.Join(p.Constraints, " | "))
	}
	if len(p.Decisions) > 0 {
		parts = append(parts, "Established takeaways:\n- "+strings.Join(p.Decisions, "\n- "))
	}
	if len(p.OpenQuestions) > 0 {
		parts = append(parts, "Open gaps/questions: "+strings.Join(p.OpenQuestions, " | "))
	}
	return strings.Join(parts, "\n")
}

func cloneSummaryPayload(in AIConversationSummaryPayload) AIConversationSummaryPayload {
	return AIConversationSummaryPayload{
		Goal:          in.Goal,
		Decisions:     cloneStringSlice(in.Decisions),
		Constraints:   cloneStringSlice(in.Constraints),
		OpenQuestions: cloneStringSlice(in.OpenQuestions),
		KeyTopics:     cloneStringSlice(in.KeyTopics),
	}
}

func appendUniqueBounded(list []string, val string, maxItems int) []string {
	val = strings.TrimSpace(val)
	if val == "" || maxItems <= 0 {
		return list
	}
	lower := strings.ToLower(val)
	for _, existing := range list {
		if strings.ToLower(existing) == lower {
			return list
		}
	}
	list = append(list, val)
	if len(list) > maxItems {
		list = list[len(list)-maxItems:]
	}
	return list
}

func selectSalientTermsFromText(text string, limit int) []string {
	terms, _ := RetrievalQueryTerms(text)
	if len(terms) == 0 {
		return nil
	}
	return selectSalientTerms(terms, min(limit, len(terms)))
}

var (
	explicitRememberRe = regexp.MustCompile(`(?i)^(?:tolong\s+)?(?:ingat(?:\s+bahwa)?|catat(?:\s+bahwa)?|remember(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?|please\s+remember(?:\s+that)?)\s+(.+)$`)
	proceduralPrefRe   = regexp.MustCompile(`(?i)\b(?:selalu\s+(?:jelaskan|jawab|gunakan|pakai|buat)|aku\s+lebih\s+suka|saya\s+lebih\s+suka|gw\s+lebih\s+suka|always\s+(?:explain|answer|use|reply|format)|i\s+prefer|please\s+always)\b`)
	semanticFactRe     = regexp.MustCompile(`(?i)\b(?:proyek\s+(?:saya|aku|ini)\s+(?:pakai|menggunakan)|stack\s+(?:saya|aku|ini)|saya\s+sedang\s+belajar|aku\s+sedang\s+belajar|my\s+stack\s+is|our\s+stack\s+uses|i\s+am\s+learning|i'm\s+learning|database\s+port\s+(?:is|sekarang)|target\s+ujian)\b`)
)

func isConstraintOrPreferenceText(s string) bool {
	return explicitRememberRe.MatchString(s) || proceduralPrefRe.MatchString(s) || semanticFactRe.MatchString(s)
}

// ExtractMemoryCandidatesFromExchange deterministically extracts durable memory candidates
// strictly from direct user intent (never from untrusted <evidence> text, mitigating OWASP ASI06)
// plus lightweight episodic learning review checkpoints.
func ExtractMemoryCandidatesFromExchange(
	question string,
	scope RetrievalScope,
	learningMode string,
	verified VerifiedAIResult,
	conversationID string,
	userMessageID string,
) []CreateAIMemoryRequest {
	q := strings.TrimSpace(question)
	if q == "" {
		return nil
	}

	scopeKind := AIMemoryScopeGlobal
	scopeID := ""
	sourceNoteID := ""
	if scope.WorkspaceID != "" {
		scopeKind = AIMemoryScopeWorkspace
		scopeID = scope.WorkspaceID
	} else if len(scope.NoteIDs) == 1 {
		scopeKind = AIMemoryScopeNote
		scopeID = scope.NoteIDs[0]
		sourceNoteID = scope.NoteIDs[0]
	}

	var out []CreateAIMemoryRequest

	// 1. Explicit "remember that..." / "ingat bahwa..." user directive.
	if m := explicitRememberRe.FindStringSubmatch(q); len(m) == 2 {
		body := strings.TrimSpace(m[1])
		if body != "" {
			tier := AIMemoryTierSemantic
			targetScopeKind := scopeKind
			targetScopeID := scopeID
			if proceduralPrefRe.MatchString(q) || proceduralPrefRe.MatchString(body) {
				tier = AIMemoryTierProcedural
				targetScopeKind = AIMemoryScopeGlobal
				targetScopeID = ""
			}
			out = append(out, CreateAIMemoryRequest{
				Tier:                 tier,
				ScopeKind:            targetScopeKind,
				ScopeID:              targetScopeID,
				Content:              TruncateRunes(body, MaxAIMemoryContentRunes),
				Confidence:           0.92,
				Importance:           0.85,
				SourceConversationID: conversationID,
				SourceMessageID:      userMessageID,
				SourceNoteID:         sourceNoteID,
			})
			return out
		}
	}

	// 2. Direct procedural preference ("selalu jelaskan...", "I prefer...", "always answer...").
	if proceduralPrefRe.MatchString(q) && utf8.RuneCountInString(q) <= 320 {
		out = append(out, CreateAIMemoryRequest{
			Tier:                 AIMemoryTierProcedural,
			ScopeKind:            AIMemoryScopeGlobal,
			SubjectKey:           "user_response_style",
			Content:              TruncateRunes(q, MaxAIMemoryContentRunes),
			Confidence:           0.82,
			Importance:           0.78,
			SourceConversationID: conversationID,
			SourceMessageID:      userMessageID,
			SourceNoteID:         sourceNoteID,
		})
	} else if semanticFactRe.MatchString(q) && utf8.RuneCountInString(q) <= 320 {
		// 3. Direct semantic fact stated by user ("my stack is...", "saya sedang belajar...").
		out = append(out, CreateAIMemoryRequest{
			Tier:                 AIMemoryTierSemantic,
			ScopeKind:            scopeKind,
			ScopeID:              scopeID,
			Content:              TruncateRunes(q, MaxAIMemoryContentRunes),
			Confidence:           0.82,
			Importance:           0.75,
			SourceConversationID: conversationID,
			SourceMessageID:      userMessageID,
			SourceNoteID:         sourceNoteID,
		})
	}

	// 4. Lightweight episodic learning checkpoint when user runs Feynman /check or /quiz with verified grounding.
	if (learningMode == AILearningModeCheck || learningMode == AILearningModeQuiz) &&
		(verified.Status == AIStatusSupported || verified.Status == AIStatusPartial) &&
		len(verified.Structured.Claims) > 0 {
		topics := selectSalientTermsFromText(q, 4)
		topicLabel := strings.Join(topics, ", ")
		if topicLabel == "" {
			topicLabel = "study review"
		}
		summary := fmt.Sprintf("Practiced %s (%s mode): %s", topicLabel, learningMode, TruncateRunes(verified.Structured.Claims[0].Text, 220))
		out = append(out, CreateAIMemoryRequest{
			Tier:                 AIMemoryTierEpisodic,
			ScopeKind:            scopeKind,
			ScopeID:              scopeID,
			SubjectKey:           NormalizeMemorySubjectKey("study_" + learningMode + "_" + topicLabel),
			Content:              TruncateRunes(summary, MaxAIMemoryContentRunes),
			Confidence:           0.75,
			Importance:           0.55,
			SourceConversationID: conversationID,
			SourceMessageID:      userMessageID,
			SourceNoteID:         sourceNoteID,
		})
	}

	return out
}
