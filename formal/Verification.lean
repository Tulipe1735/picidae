import Std

namespace Verification

-- A finite candidate catalogue can be represented by a list at the call site.
structure Problem (Test Req : Type) where
  must : Test → Prop
  required : Req → Prop
  covers : Test → Req → Prop
  cost : Test → Nat

variable {T R : Type}

def feasible (p : Problem T R) (plan : List T) : Prop :=
  (∀ t, p.must t → t ∈ plan) ∧
  (∀ r, p.required r → ∃ t ∈ plan, p.covers t r)

def total (p : Problem T R) (plan : List T) : Nat :=
  (plan.map p.cost).sum

def optimal (p : Problem T R) (plan : List T) : Prop :=
  feasible p plan ∧ ∀ other, feasible p other → total p plan ≤ total p other

-- Costs are expressed in the same discrete unit. The lower bound is an assumption.
theorem skipInference (base lower post inference : Nat)
    (validBound : lower ≤ post) (threshold : base ≤ lower + inference) :
    base ≤ post + inference :=
  Nat.le_trans threshold (Nat.add_le_add_right validBound inference)

end Verification
