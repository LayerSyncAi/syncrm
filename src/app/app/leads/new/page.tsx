"use client";

import { useState, useEffect, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useMutation } from "convex/react";
import { motion, AnimatePresence } from "framer-motion";
import { api } from "../../../../../convex/_generated/api";
import { Id } from "../../../../../convex/_generated/dataModel";
import { areaMatchesLocation, canonicalizeArea } from "../../../../../convex/lib/locations";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StaggeredDropDown } from "@/components/ui/staggered-dropdown";
import { Textarea } from "@/components/ui/textarea";
import { Modal } from "@/components/ui/modal";
import { CurrencyInput } from "@/components/ui/currency-input";
import { formatMoney } from "@/lib/currency";
import { useRequireAuth } from "@/hooks/useAuth";
import { DuplicateWarning } from "@/components/leads/duplicate-warning";
import { leadToasts, contactToasts, locationToasts } from "@/lib/toast";
import { LEAD_SOURCE_OPTIONS, type LeadSource } from "@/lib/lead-sources";
import { validateName, validatePhone, validateEmail } from "@/lib/validators";

type Source = LeadSource;

type InterestType = "rent" | "buy" | "stand";

interface FieldState {
  value: string;
  touched: boolean;
  error?: string;
}

interface Contact {
  _id: Id<"contacts">;
  name: string;
  phone?: string;
  email?: string;
  company?: string;
  ownerNames: string[];
}

interface PropertyResult {
  _id: Id<"properties">;
  title: string;
  type: string;
  listingType: "rent" | "sale";
  price: number;
  currency: string;
  location: string;
  bedrooms?: number;
  bathrooms?: number;
  area: number;
  status: string;
}

const createEmptyFieldState = (value: string = ""): FieldState => ({
  value,
  touched: false,
  error: undefined,
});

// Symbol + separators, safe for the app's non-ISO codes (ZiG/ZWL).
const formatPrice = (price: number, currency: string) =>
  formatMoney(price, currency, { decimals: 0 });

export default function NewLeadPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, isLoading: authLoading, isAdmin } = useRequireAuth();

  // Pre-fill from URL params (property-first flow)
  const prefillPropertyId = searchParams.get("propertyId");
  const prefillInterestType = searchParams.get("interestType");

  // Contact selection state
  const [selectedContactId, setSelectedContactId] = useState<Id<"contacts"> | "">("");
  const [contactSearchInput, setContactSearchInput] = useState("");
  const [debouncedContactSearch, setDebouncedContactSearch] = useState("");
  const [showContactDropdown, setShowContactDropdown] = useState(false);
  const [contactError, setContactError] = useState<string | undefined>();

  // New contact modal state
  const [showNewContactModal, setShowNewContactModal] = useState(false);
  const [newContactName, setNewContactName] = useState<FieldState>(createEmptyFieldState());
  const [newContactPhone, setNewContactPhone] = useState<FieldState>(createEmptyFieldState());
  const [newContactEmail, setNewContactEmail] = useState<FieldState>(createEmptyFieldState());
  const [newContactCompany, setNewContactCompany] = useState("");
  const [isCreatingContact, setIsCreatingContact] = useState(false);
  const [newContactError, setNewContactError] = useState("");

  // Lead form state
  const [source, setSource] = useState<Source>("walk_in");
  const [interestType, setInterestType] = useState<InterestType>(
    prefillInterestType === "buy" || prefillInterestType === "rent" || prefillInterestType === "stand"
      ? prefillInterestType
      : "rent"
  );
  const [budgetCurrency, setBudgetCurrency] = useState("USD");
  const [budgetMin, setBudgetMin] = useState("");
  const [budgetMax, setBudgetMax] = useState("");
  const [budgetMinTouched, setBudgetMinTouched] = useState(false);
  const [budgetMaxTouched, setBudgetMaxTouched] = useState(false);
  const [budgetError, setBudgetError] = useState<string | undefined>();
  const [preferredAreas, setPreferredAreas] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [selectedStage, setSelectedStage] = useState<string>("");
  const [selectedOwner, setSelectedOwner] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState("");

  // New location state
  const [newLocation, setNewLocation] = useState("");
  const [isAddingLocation, setIsAddingLocation] = useState(false);

  // Property attachment state (inline multi-select)
  const [selectedPropertyIds, setSelectedPropertyIds] = useState<Set<Id<"properties">>>(
    () => {
      const initial = new Set<Id<"properties">>();
      if (prefillPropertyId) {
        initial.add(prefillPropertyId as Id<"properties">);
      }
      return initial;
    }
  );
  const [propertySearchInput, setPropertySearchInput] = useState("");
  const [debouncedPropertySearch, setDebouncedPropertySearch] = useState("");
  const [showPropertySection, setShowPropertySection] = useState(!!prefillPropertyId);
  const [propertyFilter, setPropertyFilter] = useState<"all" | "recommended">("all");

  // Debounce contact search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedContactSearch(contactSearchInput);
    }, 300);
    return () => clearTimeout(timer);
  }, [contactSearchInput]);

  // Debounce property search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedPropertySearch(propertySearchInput);
    }, 300);
    return () => clearTimeout(timer);
  }, [propertySearchInput]);

  // Queries
  const stages = useQuery(api.stages.list);
  const locations = useQuery(api.locations.list);
  const users = useQuery(api.users.listForAssignment);
  // "Stand" (a SyncDev stand) is offered only to people who use SyncDev.
  const hub = useQuery(api.hub.getContext);
  const canPickStand = !!hub?.myModules?.includes("dev") || interestType === "stand";
  const contactsResult = useQuery(
    api.contacts.list,
    user ? { q: debouncedContactSearch || undefined } : "skip"
  );
  const contacts = contactsResult?.items;

  // Property search query - only active when section is open
  const listingTypeForSearch = interestType === "buy" ? "sale" as const : "rent" as const;
  const propertyResults = useQuery(
    api.properties.search,
    showPropertySection && user
      ? {
          q: debouncedPropertySearch || undefined,
          limit: 100,
        }
      : "skip"
  );

  // Get selected contact details
  const selectedContact = contacts?.find((c: Contact) => c._id === selectedContactId);

  // Mutations
  const createLeadWithProperties = useMutation(api.leads.createWithProperties);
  const createContact = useMutation(api.contacts.create);
  const createLocation = useMutation(api.locations.create);
  const seedLocations = useMutation(api.locations.seedDefaultsIfEmpty);
  const syncLocations = useMutation(api.locations.syncDefaults);

  // Seed locations on first load; top up existing orgs that were seeded from
  // the older, smaller dataset so previously-missing suburbs become available.
  useEffect(() => {
    if (user && locations !== undefined) {
      // Best-effort housekeeping; refused (harmlessly) in the read-only
      // platform view, so never let the rejection surface.
      if (locations.length === 0) {
        seedLocations().catch(() => {});
      } else {
        syncLocations().catch(() => {});
      }
    }
    // Run once per mount when locations first resolve.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, locations !== undefined]);

  // Set default stage when stages load
  useEffect(() => {
    if (stages && stages.length > 0 && !selectedStage) {
      const firstStage = stages.find((s) => s.order === 1) || stages[0];
      setSelectedStage(firstStage._id);
    }
  }, [stages, selectedStage]);

  // Validate budget range
  useEffect(() => {
    if (budgetMin && budgetMax) {
      const min = parseFloat(budgetMin);
      const max = parseFloat(budgetMax);
      if (!isNaN(min) && !isNaN(max) && min > max) {
        setBudgetError("Minimum budget cannot exceed maximum budget");
      } else {
        setBudgetError(undefined);
      }
    } else {
      setBudgetError(undefined);
    }
  }, [budgetMin, budgetMax]);

  // Filter property results based on active filter tab
  const availableProperties = useMemo(() => {
    if (!propertyResults) return [];
    if (propertyFilter === "all") return propertyResults;

    // "recommended" — match on listing type, budget range, and preferred areas
    return propertyResults.filter((p: PropertyResult) => {
      // Must match interest type → listing type
      const expectedListingType = interestType === "buy" ? "sale" : "rent";
      if (p.listingType !== expectedListingType) return false;

      // Budget range check
      const min = budgetMin ? parseFloat(budgetMin) : undefined;
      const max = budgetMax ? parseFloat(budgetMax) : undefined;
      if (min !== undefined && !isNaN(min) && p.price < min) return false;
      if (max !== undefined && !isNaN(max) && p.price > max) return false;

      // Preferred area check (if any areas specified, property must match one).
      // Uses the shared normalized/alias-aware matcher so the preview matches
      // exactly how lead qualification & AI suggestions will score it.
      if (preferredAreas.length > 0) {
        const matchesArea = preferredAreas.some((area) =>
          areaMatchesLocation(area, p.location)
        );
        if (!matchesArea) return false;
      }

      return true;
    });
  }, [propertyResults, propertyFilter, interestType, budgetMin, budgetMax, preferredAreas]);

  // Separate: properties selected but not in current search results (show them as tags)
  const selectedPropertyList = useMemo(() => {
    if (!propertyResults) return [];
    return propertyResults.filter((p: PropertyResult) => selectedPropertyIds.has(p._id));
  }, [propertyResults, selectedPropertyIds]);

  const handleNewContactFieldChange = (
    field: "name" | "phone" | "email",
    value: string,
    validator: (value: string) => string | undefined
  ) => {
    const setter = field === "name" ? setNewContactName : field === "phone" ? setNewContactPhone : setNewContactEmail;
    setter((prev) => ({
      value,
      touched: prev.touched,
      error: prev.touched ? validator(value) : undefined,
    }));
  };

  const handleNewContactFieldBlur = (
    field: "name" | "phone" | "email",
    validator: (value: string) => string | undefined
  ) => {
    const setter = field === "name" ? setNewContactName : field === "phone" ? setNewContactPhone : setNewContactEmail;
    const state = field === "name" ? newContactName : field === "phone" ? newContactPhone : newContactEmail;
    setter({
      ...state,
      touched: true,
      error: validator(state.value),
    });
  };

  const handleAddArea = (area: string) => {
    // Canonicalize so a hand-typed variant ("Mt Pleasant") is recorded under
    // the same name a suggestion would use, keeping it matchable.
    const canonical = canonicalizeArea(area);
    if (
      canonical &&
      !preferredAreas.some((a) => a.toLowerCase() === canonical.toLowerCase())
    ) {
      setPreferredAreas([...preferredAreas, canonical]);
    }
  };

  const handleRemoveArea = (area: string) => {
    setPreferredAreas(preferredAreas.filter((a) => a !== area));
  };

  const handleAddNewLocation = async () => {
    if (!newLocation.trim()) return;
    setIsAddingLocation(true);
    // Always record the area on the lead first — a missing suggestion must
    // never block the user from capturing the client's actual preference.
    handleAddArea(newLocation);
    try {
      // Best-effort: also persist it to the org's reusable suggestion list.
      await createLocation({ name: newLocation });
      locationToasts.created(canonicalizeArea(newLocation));
    } catch (err: unknown) {
      // Duplicates (or other persist failures) are non-fatal: the area is
      // already attached to the lead above, so just skip the suggestion save.
      const errorMessage = err instanceof Error ? err.message : "Failed to add location";
      if (!/already exists/i.test(errorMessage)) {
        locationToasts.createFailed(errorMessage);
      }
    } finally {
      setNewLocation("");
      setIsAddingLocation(false);
    }
  };

  const toggleProperty = (propertyId: Id<"properties">) => {
    setSelectedPropertyIds((prev) => {
      const next = new Set(prev);
      if (next.has(propertyId)) {
        next.delete(propertyId);
      } else {
        next.add(propertyId);
      }
      return next;
    });
  };

  const removeProperty = (propertyId: Id<"properties">) => {
    setSelectedPropertyIds((prev) => {
      const next = new Set(prev);
      next.delete(propertyId);
      return next;
    });
  };

  const validateNewContactForm = (): boolean => {
    const nameError = validateName(newContactName.value);
    const phoneError = validatePhone(newContactPhone.value);
    const emailError = validateEmail(newContactEmail.value);

    setNewContactName((prev) => ({ ...prev, touched: true, error: nameError }));
    setNewContactPhone((prev) => ({ ...prev, touched: true, error: phoneError }));
    setNewContactEmail((prev) => ({ ...prev, touched: true, error: emailError }));

    return !nameError && !phoneError && !emailError;
  };

  const handleCreateNewContact = async () => {
    if (!validateNewContactForm()) return;

    setIsCreatingContact(true);
    setNewContactError("");
    try {
      const newContactId = await createContact({
        name: newContactName.value.trim(),
        phone: newContactPhone.value.trim() || undefined,
        email: newContactEmail.value.trim() || undefined,
        company: newContactCompany.trim() || undefined,
      });

      setSelectedContactId(newContactId);
      setContactSearchInput(newContactName.value.trim());
      setShowNewContactModal(false);
      setContactError(undefined);
      contactToasts.created(newContactName.value.trim());

      setNewContactName(createEmptyFieldState());
      setNewContactPhone(createEmptyFieldState());
      setNewContactEmail(createEmptyFieldState());
      setNewContactCompany("");
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : "Failed to create contact";
      setNewContactError(errorMessage);
      contactToasts.saveFailed(errorMessage);
    } finally {
      setIsCreatingContact(false);
    }
  };

  const validateForm = (): boolean => {
    if (!selectedContactId) {
      setContactError("Please select a contact");
      return false;
    }
    setContactError(undefined);

    if (budgetError) {
      return false;
    }

    if (!selectedStage) {
      setFormError("Please select a stage");
      return false;
    }

    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");

    if (!validateForm()) {
      return;
    }

    setIsSubmitting(true);
    try {
      // Stand leads are matched to SyncDev stands, never to properties.
      const propertyIdsToSend = interestType === "stand" ? [] : Array.from(selectedPropertyIds);
      const propertyCount = propertyIdsToSend.length;
      const leadId = await createLeadWithProperties({
        contactId: selectedContactId as Id<"contacts">,
        source,
        interestType,
        budgetCurrency: budgetCurrency || undefined,
        budgetMin: budgetMin ? parseFloat(budgetMin) : undefined,
        budgetMax: budgetMax ? parseFloat(budgetMax) : undefined,
        preferredAreas,
        notes: notes.trim(),
        stageId: selectedStage as Id<"pipelineStages">,
        ownerUserId:
          isAdmin && selectedOwner
            ? (selectedOwner as Id<"users">)
            : undefined,
        propertyIds: propertyIdsToSend.length > 0 ? propertyIdsToSend : undefined,
      });
      if (propertyCount > 1) {
        leadToasts.created(`${propertyCount} leads created — one per property`);
      } else {
        leadToasts.created();
      }
      if (propertyCount > 1) {
        router.push("/app/leads");
      } else {
        router.push(`/app/leads/${leadId}`);
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : "Failed to create lead";
      setFormError(errorMessage);
      leadToasts.createFailed(errorMessage);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSelectContact = (contact: Contact) => {
    setSelectedContactId(contact._id);
    setContactSearchInput(contact.name);
    setShowContactDropdown(false);
    setContactError(undefined);
  };

  if (authLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const selectedStageData = stages?.find((s) => s._id === selectedStage);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-h1">Create Lead</h1>
        <p className="text-sm text-text-muted">
          Quick capture for new opportunities. Attach properties now or later.
        </p>
      </div>

      {/* #34: Form error slide-in */}
      <AnimatePresence>
      {formError && (
        <motion.div
          initial={{ opacity: 0, height: 0, marginBottom: 0 }}
          animate={{ opacity: 1, height: "auto", marginBottom: 0 }}
          exit={{ opacity: 0, height: 0, marginBottom: 0 }}
          transition={{ type: "spring", stiffness: 300, damping: 24 }}
          className="overflow-hidden"
        >
        <div className="rounded-lg bg-danger/10 p-4 text-danger text-sm">
          {formError}
        </div>
        </motion.div>
      )}
      </AnimatePresence>

      <form onSubmit={handleSubmit}>
        <div className="grid gap-6 lg:grid-cols-[1fr_400px]" style={{ minWidth: 0 }}>
          {/* Left column: Lead details */}
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 300, damping: 24 }}
          >
          <Card className="p-5">
            <div className="grid gap-4 md:grid-cols-2">
              {/* Contact Selection */}
              <div className="space-y-2 md:col-span-2">
                <Label className="flex items-center gap-1">
                  Contact <span className="text-danger">*</span>
                </Label>
                {contactError && (
                  <p className="text-xs text-danger">{contactError}</p>
                )}
                <div className="relative">
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Input
                        placeholder="Search contacts by name, phone, or email..."
                        value={contactSearchInput}
                        onChange={(e) => {
                          setContactSearchInput(e.target.value);
                          setShowContactDropdown(true);
                          if (selectedContactId) {
                            setSelectedContactId("");
                          }
                        }}
                        onFocus={() => setShowContactDropdown(true)}
                        error={!!contactError}
                      />
                      {showContactDropdown && contacts && (
                        <div className="absolute z-10 mt-1 w-full rounded-md border border-border-strong bg-card-bg shadow-lg max-h-60 overflow-auto">
                          {contacts.length === 0 ? (
                            <div className="p-3 text-sm text-text-muted">
                              {debouncedContactSearch
                                ? "No contacts found. Create a new one?"
                                : "Start typing to search contacts..."}
                            </div>
                          ) : (
                            contacts.map((contact: Contact) => (
                              <button
                                key={contact._id}
                                type="button"
                                className="w-full px-3 py-2 text-left hover:bg-gray-100 transition-colors flex flex-col"
                                onClick={() => handleSelectContact(contact)}
                              >
                                <span className="font-medium">{contact.name}</span>
                                <span className="text-sm text-text-muted">
                                  {contact.phone}
                                  {contact.email && ` \u00B7 ${contact.email}`}
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setShowContactDropdown(false);
                        setShowNewContactModal(true);
                      }}
                    >
                      + New Contact
                    </Button>
                  </div>
                </div>
              </div>

              {/* #34b: Selected contact info slide-in */}
              <AnimatePresence>
              {selectedContact && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ type: "spring", stiffness: 300, damping: 24 }}
                  className="md:col-span-2 overflow-hidden"
                >
                <div className="rounded-lg bg-gray-50 p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-text-muted">Selected Contact</span>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-8 px-2 text-xs"
                      onClick={() => {
                        setSelectedContactId("");
                        setContactSearchInput("");
                      }}
                    >
                      Change
                    </Button>
                  </div>
                  <div className="grid gap-3 md:grid-cols-3">
                    <div>
                      <Label className="text-xs text-text-muted">Name</Label>
                      <p className="font-medium">{selectedContact.name}</p>
                    </div>
                    <div>
                      <Label className="text-xs text-text-muted">Phone</Label>
                      <p>{selectedContact.phone}</p>
                    </div>
                    <div>
                      <Label className="text-xs text-text-muted">Email</Label>
                      <p>{selectedContact.email || "-"}</p>
                    </div>
                  </div>
                </div>
                </motion.div>
              )}
              </AnimatePresence>

              {/* Duplicate Detection Warning */}
              {selectedContact && (
                <div className="md:col-span-2">
                  <DuplicateWarning
                    email={selectedContact.email}
                    phone={selectedContact.phone}
                  />
                </div>
              )}

              {/* Interest Type */}
              <div className="space-y-2">
                <Label className="flex items-center gap-1">
                  Interest type <span className="text-danger">*</span>
                </Label>
                <StaggeredDropDown
                  value={interestType}
                  onChange={(val) => setInterestType(val as InterestType)}
                  options={[
                    { value: "rent", label: "Rent" },
                    { value: "buy", label: "Buy" },
                    ...(canPickStand ? [{ value: "stand", label: "Stand", description: "A stand in a SyncDev development" }] : []),
                  ]}
                />
              </div>

              {/* Source */}
              <div className="space-y-2">
                <Label className="flex items-center gap-1">
                  Source <span className="text-danger">*</span>
                </Label>
                <StaggeredDropDown
                  value={source}
                  onChange={(val) => setSource(val as Source)}
                  options={LEAD_SOURCE_OPTIONS}
                />
              </div>

              {/* Budget Min */}
              <div className="space-y-2">
                <Label>Budget Min</Label>
                <CurrencyInput
                  value={budgetMin}
                  onChange={setBudgetMin}
                  onBlur={() => setBudgetMinTouched(true)}
                  currency={budgetCurrency}
                  onCurrencyChange={setBudgetCurrency}
                  placeholder="0.00"
                  touched={budgetMinTouched}
                  error={budgetError}
                />
              </div>

              {/* Budget Max */}
              <div className="space-y-2">
                <Label>Budget Max</Label>
                <CurrencyInput
                  value={budgetMax}
                  onChange={setBudgetMax}
                  onBlur={() => setBudgetMaxTouched(true)}
                  currency={budgetCurrency}
                  onCurrencyChange={setBudgetCurrency}
                  placeholder="0.00"
                  touched={budgetMaxTouched}
                />
              </div>

              {/* Initial Stage */}
              <div className="space-y-2">
                <Label className="flex items-center gap-1">
                  Initial Stage <span className="text-danger">*</span>
                </Label>
                <StaggeredDropDown
                  value={selectedStage}
                  onChange={(val) => setSelectedStage(val)}
                  options={stages?.map((stage) => ({ value: stage._id, label: stage.name })) ?? []}
                />
                {selectedStageData?.description && (
                  <p className="text-xs text-text-muted mt-1">
                    {selectedStageData.description}
                  </p>
                )}
              </div>

              {/* Assign to (Admin only) */}
              {isAdmin && (
                <div className="space-y-2">
                  <Label>Assign to</Label>
                  <StaggeredDropDown
                    value={selectedOwner}
                    onChange={(val) => setSelectedOwner(val)}
                    options={[
                      { value: "", label: "Myself" },
                      ...(users?.map((u) => ({ value: u._id, label: u.name })) ?? []),
                    ]}
                  />
                </div>
              )}

              {/* Preferred Areas */}
              <div className="space-y-2 md:col-span-2">
                <Label>Preferred Areas</Label>
                <div className="flex gap-2">
                  <StaggeredDropDown
                    value=""
                    onChange={(val) => {
                      if (val) {
                        handleAddArea(val);
                      }
                    }}
                    className="flex-1"
                    placeholder="Select a location..."
                    searchable
                    options={[
                      { value: "", label: "Select a location..." },
                      ...(locations?.map((loc) => ({ value: loc.name, label: loc.name })) ?? []),
                    ]}
                  />
                </div>
                <div className="flex gap-2 mt-2">
                  <Input
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                    placeholder="Add new location..."
                    className="flex-1"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddNewLocation();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleAddNewLocation}
                    disabled={isAddingLocation || !newLocation.trim()}
                  >
                    {isAddingLocation ? "Adding..." : "Add"}
                  </Button>
                </div>
                {preferredAreas.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {preferredAreas.map((area) => (
                      <span
                        key={area}
                        className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-3 py-1 text-sm text-primary-ink"
                      >
                        {area}
                        <button
                          type="button"
                          onClick={() => handleRemoveArea(area)}
                          className="hover:text-danger"
                        >
                          &times;
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Notes */}
              <div className="space-y-2 md:col-span-2">
                <Label>Notes</Label>
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Additional notes about this lead..."
                />
              </div>
            </div>
          </Card>
          </motion.div>

          {/* Right column: Property attachment */}
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 300, damping: 24, delay: 0.08 }}
            className="space-y-4"
          >
            {interestType === "stand" ? (
              <Card className="p-5">
                <h3 className="text-sm font-semibold">Stands</h3>
                <p className="text-xs text-text-muted mt-0.5">
                  Stand leads are matched to SyncDev stands, not properties. Once the lead is saved, attach the stands they are interested in and say what they want on the lead.
                </p>
              </Card>
            ) : (
            <Card className="p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-sm font-semibold">Attach Properties</h3>
                  <p className="text-xs text-text-muted mt-0.5">
                    Optional. You can also attach later.
                  </p>
                </div>
                {!showPropertySection && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-8 px-3 text-xs"
                    onClick={() => setShowPropertySection(true)}
                  >
                    + Add
                  </Button>
                )}
              </div>

              {/* Selected properties as dismissable tags */}
              {selectedPropertyIds.size > 0 && (
                <div className="space-y-2 mb-4">
                  <p className="text-xs text-text-muted font-medium">
                    {selectedPropertyIds.size} propert{selectedPropertyIds.size !== 1 ? "ies" : "y"} selected
                  </p>
                  <div className="space-y-2">
                    {selectedPropertyList.map((property: PropertyResult) => (
                      <div
                        key={property._id}
                        className="flex items-center justify-between rounded-lg border border-primary/20 bg-primary/5 p-2.5 text-sm"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-medium truncate">{property.title}</p>
                          <p className="text-xs text-text-muted">
                            {formatPrice(property.price, property.currency)} &middot; {property.location}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeProperty(property._id)}
                          className="ml-2 shrink-0 rounded p-1 text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                          aria-label={`Remove ${property.title}`}
                        >
                          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                            <path d="M10.5 3.5L3.5 10.5M3.5 3.5L10.5 10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                          </svg>
                        </button>
                      </div>
                    ))}
                    {/* Show count of properties not in current search results */}
                    {selectedPropertyIds.size > selectedPropertyList.length && selectedPropertyList.length > 0 && (
                      <p className="text-xs text-text-muted">
                        +{selectedPropertyIds.size - selectedPropertyList.length} more not shown in current search
                      </p>
                    )}
                  </div>
                </div>
              )}

              {showPropertySection && (
                <div className="space-y-3">
                  <Input
                    placeholder="Search by title or location..."
                    value={propertySearchInput}
                    onChange={(e) => setPropertySearchInput(e.target.value)}
                  />
                  <div className="flex gap-2">
                    {(["all", "recommended"] as const).map((filter) => (
                      <button
                        key={filter}
                        type="button"
                        onClick={() => setPropertyFilter(filter)}
                        className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                          propertyFilter === filter
                            ? "bg-primary text-primary-foreground"
                            : "bg-border text-text-muted hover:bg-border-strong"
                        }`}
                      >
                        {filter === "all" ? "All available" : "Recommended"}
                      </button>
                    ))}
                  </div>
                  {propertyFilter === "recommended" && (
                    <p className="text-xs text-text-muted">
                      Filtered by {interestType === "buy" ? "sale" : "rental"} properties
                      {budgetMin || budgetMax ? ", budget range" : ""}
                      {preferredAreas.length > 0 ? ", preferred areas" : ""}
                    </p>
                  )}

                  <div className="space-y-2 max-h-[360px] overflow-y-auto">
                    {!propertyResults ? (
                      <div className="flex items-center justify-center py-4">
                        <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-primary" />
                      </div>
                    ) : availableProperties.length === 0 ? (
                      <p className="text-sm text-text-muted py-4 text-center">
                        {debouncedPropertySearch
                          ? "No properties match your search."
                          : "No available properties found."}
                      </p>
                    ) : (
                      availableProperties.map((property: PropertyResult) => {
                        const isSelected = selectedPropertyIds.has(property._id);
                        return (
                          <label
                            key={property._id}
                            className={`flex items-center gap-3 rounded-lg border p-3 text-sm cursor-pointer transition-colors ${
                              isSelected
                                ? "border-primary/40 bg-primary/5"
                                : "border-border-strong hover:bg-card-bg/50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleProperty(property._id)}
                              className="rounded border-border shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="font-medium truncate">{property.title}</p>
                              <p className="text-xs text-text-muted">
                                {formatPrice(property.price, property.currency)}
                                {" \u00B7 "}
                                {property.location}
                                {property.bedrooms !== undefined && ` \u00B7 ${property.bedrooms} bed`}
                                {" \u00B7 "}
                                {property.area} m²
                              </p>
                            </div>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                property.status === "available"
                                  ? "bg-green-100 text-green-700"
                                  : "bg-amber-100 text-amber-700"
                              }`}
                            >
                              {property.status === "available" ? "Available" : "Under Offer"}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </Card>
            )}

            {/* Save CTA */}
            <div className="flex gap-3">
              <Button
                type="button"
                variant="secondary"
                onClick={() => router.back()}
                className="flex-1"
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSubmitting} className="flex-1">
                {isSubmitting
                  ? "Saving..."
                  : selectedPropertyIds.size > 0 && interestType !== "stand"
                    ? `Save lead + ${selectedPropertyIds.size} propert${selectedPropertyIds.size !== 1 ? "ies" : "y"}`
                    : "Save lead"}
              </Button>
            </div>
          </motion.div>
        </div>
      </form>

      {/* New Contact Modal */}
      <Modal
        open={showNewContactModal}
        title="Create New Contact"
        description="Add a new contact to use for this lead. This contact will also be available in your contacts list."
        onClose={() => setShowNewContactModal(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setShowNewContactModal(false)}
              disabled={isCreatingContact}
            >
              Cancel
            </Button>
            <Button onClick={handleCreateNewContact} disabled={isCreatingContact}>
              {isCreatingContact ? "Creating..." : "Create Contact"}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {newContactError && (
            <div className="rounded-lg bg-danger/10 p-4 text-danger text-sm">
              {newContactError}
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label className="flex items-center gap-1">
                Name <span className="text-danger">*</span>
              </Label>
              {newContactName.touched && newContactName.error && (
                <p className="text-xs text-danger">{newContactName.error}</p>
              )}
              <Input
                value={newContactName.value}
                onChange={(e) => handleNewContactFieldChange("name", e.target.value, validateName)}
                onBlur={() => handleNewContactFieldBlur("name", validateName)}
                placeholder="John Doe"
                error={newContactName.touched && !!newContactName.error}
              />
            </div>

            <div className="space-y-2">
              <Label>Phone</Label>
              {newContactPhone.touched && newContactPhone.error && (
                <p className="text-xs text-danger">{newContactPhone.error}</p>
              )}
              <Input
                value={newContactPhone.value}
                onChange={(e) => handleNewContactFieldChange("phone", e.target.value, validatePhone)}
                onBlur={() => handleNewContactFieldBlur("phone", validatePhone)}
                placeholder="+263 77 123 4567"
                error={newContactPhone.touched && !!newContactPhone.error}
              />
            </div>

            <div className="space-y-2">
              <Label>Email</Label>
              {newContactEmail.touched && newContactEmail.error && (
                <p className="text-xs text-danger">{newContactEmail.error}</p>
              )}
              <Input
                type="email"
                value={newContactEmail.value}
                onChange={(e) => handleNewContactFieldChange("email", e.target.value, validateEmail)}
                onBlur={() => handleNewContactFieldBlur("email", validateEmail)}
                placeholder="john@example.com"
                error={newContactEmail.touched && !!newContactEmail.error}
              />
            </div>

            <div className="space-y-2">
              <Label>Company</Label>
              <Input
                value={newContactCompany}
                onChange={(e) => setNewContactCompany(e.target.value)}
                placeholder="Company name"
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* Click outside to close dropdown */}
      {showContactDropdown && (
        <div
          className="fixed inset-0 z-0"
          onClick={() => setShowContactDropdown(false)}
        />
      )}
    </div>
  );
}
