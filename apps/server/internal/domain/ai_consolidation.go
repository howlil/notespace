package domain

import (
	"fmt"
	"math"
	"strings"
	"time"
)

type ConsolidationOptions struct {
	StaleEpisodicDays     float64
	DecayArchiveThreshold float64
	MinAccessToKeep       int
}

func DefaultConsolidationOptions() ConsolidationOptions {
	return ConsolidationOptions{
		StaleEpisodicDays:     30.0,
		DecayArchiveThreshold: 0.25,
		MinAccessToKeep:       2,
	}
}

type ProceduralSkillProposal struct {
	ProposalKey     string   `json:"proposalKey"`
	ScopeKind       string   `json:"scopeKind"`
	ScopeID         string   `json:"scopeId,omitempty"`
	SubjectKey      string   `json:"subjectKey"`
	SuggestedRule   string   `json:"suggestedRule"`
	Reason          string   `json:"reason"`
	SourceMemoryIDs []string `json:"sourceMemoryIds"`
}

type ApproveProceduralProposalRequest struct {
	ScopeKind     string `json:"scopeKind,omitempty"`
	ScopeID       string `json:"scopeId,omitempty"`
	SubjectKey    string `json:"subjectKey"`
	SuggestedRule string `json:"suggestedRule"`
	Pinned        bool   `json:"pinned,omitempty"`
}

type ConsolidationPlan struct {
	ArchiveIDs []string
	Digests    []CreateAIMemoryRequest
}

type ConsolidationReport struct {
	ArchivedCount  int                       `json:"archivedCount"`
	DigestsCreated int                       `json:"digestsCreated"`
	Proposals      []ProceduralSkillProposal `json:"proposals"`
	RanAt          string                    `json:"ranAt"`
}

type AIDiagnosticsSnapshot struct {
	TotalChunks            int                       `json:"totalChunks"`
	EmbeddedChunks         int                       `json:"embeddedChunks"`
	EmbeddedPercent        float64                   `json:"embeddedPercent"`
	SyncedNotes            int                       `json:"syncedNotes"`
	SyncedWorkspaces       int                       `json:"syncedWorkspaces"`
	ActiveMemories         int                       `json:"activeMemories"`
	PinnedMemories         int                       `json:"pinnedMemories"`
	SupersededMemories     int                       `json:"supersededMemories"`
	RetractedMemories      int                       `json:"retractedMemories"`
	MemoriesByTier         map[string]int            `json:"memoriesByTier"`
	CompactedConversations int                       `json:"compactedConversations"`
	LearningStats          LearningOverviewStats     `json:"learningStats"`
	TotalReviews           int                       `json:"totalReviews"`
	PendingProposals       []ProceduralSkillProposal `json:"pendingProposals"`
}

// ComputeMemoryRecencyDecay returns the exponential decay factor in (0, 1] for a memory at time now.
func ComputeMemoryRecencyDecay(mem AIMemory, now time.Time) float64 {
	refStr := strings.TrimSpace(mem.LastAccessedAt)
	if refStr == "" {
		refStr = strings.TrimSpace(mem.UpdatedAt)
	}
	refTime, err := time.Parse(time.RFC3339, refStr)
	if err != nil {
		if t2, err2 := time.Parse(time.RFC3339Nano, refStr); err2 == nil {
			refTime = t2
		} else {
			return 1.0
		}
	}
	days := now.Sub(refTime).Hours() / 24.0
	if days <= 0 {
		return 1.0
	}
	stability := mem.Stability
	if stability < 1.0 {
		stability = 1.0
	}
	return math.Exp(-days / (14.0 * stability))
}

// EvaluateMemoryDecayAndArchive selects stale, unpinned, low-access episodic memories
// whose decay fell below threshold for safe retraction/archival, and compresses groups of >=3
// archived episodic items in the same scope into a compact digest memory.
func EvaluateMemoryDecayAndArchive(memories []AIMemory, now time.Time, opts ConsolidationOptions) ConsolidationPlan {
	if opts.StaleEpisodicDays <= 0 {
		opts = DefaultConsolidationOptions()
	}
	plan := ConsolidationPlan{}
	byScope := map[string][]AIMemory{}

	for _, mem := range memories {
		if mem.Status != AIMemoryStatusActive || mem.Pinned {
			continue
		}
		if mem.Tier != AIMemoryTierEpisodic {
			continue
		}
		if mem.AccessCount >= opts.MinAccessToKeep {
			continue
		}
		refStr := strings.TrimSpace(mem.LastAccessedAt)
		if refStr == "" {
			refStr = strings.TrimSpace(mem.UpdatedAt)
		}
		refTime, err := parseLearningTimestamp(refStr)
		if err != nil {
			continue
		}
		ageDays := now.UTC().Sub(refTime).Hours() / 24.0
		if ageDays < opts.StaleEpisodicDays {
			continue
		}
		decay := ComputeMemoryRecencyDecay(mem, now.UTC())
		if decay > opts.DecayArchiveThreshold {
			continue
		}

		plan.ArchiveIDs = append(plan.ArchiveIDs, mem.ID)
		scopeKey := mem.ScopeKind + "|" + mem.ScopeID
		byScope[scopeKey] = append(byScope[scopeKey], mem)
	}

	for _, group := range byScope {
		if len(group) < 3 {
			continue
		}
		snippets := make([]string, 0, min(5, len(group)))
		for i := 0; i < len(group) && len(snippets) < 5; i++ {
			snippets = append(snippets, TruncateRunes(strings.TrimSpace(group[i].Content), 90))
		}
		digestBody := fmt.Sprintf("Consolidated %d earlier study sessions: %s", len(group), strings.Join(snippets, " | "))
		plan.Digests = append(plan.Digests, CreateAIMemoryRequest{
			Tier:       AIMemoryTierEpisodic,
			ScopeKind:  group[0].ScopeKind,
			ScopeID:    group[0].ScopeID,
			SubjectKey: NormalizeMemorySubjectKey("episodic_digest_" + now.UTC().Format("2006_01")),
			Content:    TruncateRunes(digestBody, MaxAIMemoryContentRunes),
			Confidence: 0.78,
			Importance: 0.65,
		})
	}

	return plan
}

// DetectProceduralSkillProposals surfaces human-in-the-loop candidates for promoting recurring
// learning gaps or heavily reinforced preferences into explicit procedural rules.
// Never auto-writes procedural memory without explicit user approval (anti-drift guardrail).
func DetectProceduralSkillProposals(memories []AIMemory) []ProceduralSkillProposal {
	existingProcSubjects := map[string]bool{}
	for _, m := range memories {
		if m.Status == AIMemoryStatusActive && m.Tier == AIMemoryTierProcedural {
			existingProcSubjects[m.SubjectKey] = true
		}
	}

	// 1. Recurring learning gaps (2+ episodic gap memories in same scope) -> propose scaffolding rule.
	type gapGroup struct {
		scopeKind string
		scopeID   string
		items     []AIMemory
	}
	gapGroups := map[string]*gapGroup{}
	var proposals []ProceduralSkillProposal
	seenKeys := map[string]bool{}

	for _, m := range memories {
		if m.Status != AIMemoryStatusActive {
			continue
		}
		if m.Tier == AIMemoryTierEpisodic && strings.HasPrefix(m.SubjectKey, "learning_gap_") {
			gKey := m.ScopeKind + "|" + m.ScopeID
			g, ok := gapGroups[gKey]
			if !ok {
				g = &gapGroup{scopeKind: m.ScopeKind, scopeID: m.ScopeID}
				gapGroups[gKey] = g
			}
			g.items = append(g.items, m)
		}

		// 2. Heavily reinforced semantic fact/preference (accessCount >= 3 or stability >= 1.5)
		// that looks like an actionable preference/workflow -> propose procedural promotion.
		if m.Tier == AIMemoryTierSemantic && (m.AccessCount >= 3 || m.Stability >= 1.5) && isConstraintOrPreferenceText(m.Content) {
			subj := NormalizeMemorySubjectKey("rule_" + m.SubjectKey)
			if existingProcSubjects[subj] || existingProcSubjects[m.SubjectKey] || seenKeys[subj] {
				continue
			}
			seenKeys[subj] = true
			proposals = append(proposals, ProceduralSkillProposal{
				ProposalKey:     subj,
				ScopeKind:       AIMemoryScopeGlobal,
				SubjectKey:      subj,
				SuggestedRule:   TruncateRunes(m.Content, MaxAIMemoryContentRunes),
				Reason:          fmt.Sprintf("Reinforced %d× across sessions (stability %.1f)", m.AccessCount, m.Stability),
				SourceMemoryIDs: []string{m.ID},
			})
		}
	}

	for _, g := range gapGroups {
		if len(g.items) < 2 {
			continue
		}
		subj := NormalizeMemorySubjectKey("scaffold_recurring_gaps_" + g.scopeID)
		if existingProcSubjects[subj] || seenKeys[subj] {
			continue
		}
		seenKeys[subj] = true
		ids := make([]string, 0, len(g.items))
		topics := make([]string, 0, min(3, len(g.items)))
		for _, item := range g.items {
			ids = append(ids, item.ID)
			if len(topics) < 3 {
				topics = append(topics, strings.TrimPrefix(item.SubjectKey, "learning_gap_"))
			}
		}
		proposals = append(proposals, ProceduralSkillProposal{
			ProposalKey:     subj,
			ScopeKind:       g.scopeKind,
			ScopeID:         g.scopeID,
			SubjectKey:      subj,
			SuggestedRule:   fmt.Sprintf("When tutoring in this scope, start with prerequisite checks and worked examples around recurring weak areas (%s).", strings.Join(topics, ", ")),
			Reason:          fmt.Sprintf("Detected %d recurring learning lapses in this scope", len(g.items)),
			SourceMemoryIDs: ids,
		})
	}

	return proposals
}
