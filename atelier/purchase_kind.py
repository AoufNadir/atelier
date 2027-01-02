"""What was bought, and what for: the program reads the words and guesses the kind; the manager corrects it in one click.

The first word that means something decides: «ماكينة SKY CUT» is a machine, «Cable SKY CUT» is a cable for the shop,
«Transport machine» is transport. The amount is only asked when the word itself leaves a doubt."""
import json
import re
import unicodedata
from functools import lru_cache

import frappe
from frappe.utils import flt

# an asset · what fits out the shop, its small tools with it · a subscription · paper and materials · rent · what is spent and gone: food, rides, taxes, cleaning
KINDS = ("as", "fit", "sub", "mat", "pre", "ex")
# accounts of the official chart that say their kind by themselves
NUMBERS = (("601", "mat"), ("6516", "sub"), ("6263", "sub"), ("6148", "pre"), ("613", "pre"))
LIST = "purchase_words"
# the workshop edits this list in the settings. `to`: the account of the official chart, or one of ours
WORDS = [
	{"name": "تهيئة المحل", "kind": "fit", "words": "كابل، كابلات، سلك، أسلاك، قابس، مقبس، قاطع كهربائي، إنارة، مصباح، مصابيح، زجاج، ديكور، جبس، خشب، دهان، طلاء، بلاط، رخام، سباكة، سباك، بلومبي، حنفية، سخان، مسامير، براغي، تهيئة، تركيب، واجهة، لافتة المحل، رفوف حائط، باب، أبواب، قفل، câble، fil électrique، prise، rallonge، disjoncteur، spot، LED، lampe، néon، vitre، vitrage، miroir، décor، placo، BA13، plâtre، bois، MDF، peinture، carrelage، faux plafond، plomberie، plombier، robinet، chauffe eau، aménagement، installation، plinthe، multiprise، porte، serrure، visserie، cheville، quincaillerie"},
	{"name": "ورق", "kind": "mat", "to": "60111", "words": "ورق، كرتون، أظرفة، papier، carton، bristol، couché، enveloppe"},
	{"name": "حبر", "kind": "mat", "to": "60112", "words": "حبر، أحبار، خرطوشة، encre، toner، cartouche"},
	{"name": "مواد الطباعة", "kind": "mat", "to": "60171", "words": "سلعة، مواد، مواد أولية، لاصق، ملصق، فينيل، فوركس، بلاستيك تغليف، autocollant، vinyle، bâche، film، lamination، pelliculage، forex، plexi، PVC، one way، oeillet، colle، spirale، matière première، marchandise، consommable"},
	{"name": "نقل وتنقل", "kind": "ex", "to": "6241", "words": "نقل، توصيل، تنقل، تنقلات، شحن، أجرة، transport، livraison، déplacement، in drive، indrive، yassir، taxi، course"},
	{"name": "برامج واشتراكات", "kind": "sub", "to": "soft", "words": "اشتراك، برنامج، برامج، رخصة، GPT، ChatGPT، abonnement، licence، logiciel، hébergement، domaine، adobe، canva، freepik"},
	{"name": "إنترنت وهاتف", "kind": "sub", "to": "6263", "words": "إنترنت، انترنت، رصيد الهاتف، internet، connexion، fibre، wifi، idoom، forfait، mobilis، djezzy، ooredoo، flexy"},
	{"name": "كراء", "kind": "pre", "to": "6148", "words": "كراء، إيجار، loyer، location"},
	{"name": "أكل وضيافة", "kind": "ex", "words": "أكل، فطور، غداء، عشاء، قهوة، شاي، مشروبات، ماء شرب، ضيافة، repas، déjeuner، restaurant، café، boisson، sandwich، pizza"},
	{"name": "خدمات وإدارة", "kind": "ex", "words": "تجارب، تصليح، إصلاح، صيانة، مستحقات، موثق، نوتار، محامي، محاسب، ضريبة، ضرائب، سجل تجاري، غرامة، إشهار، إعلان، فاتورة، تكوين، راتب، أجر، أجور، réparation، entretien، maintenance، essai، notaire، avocat، comptable، quittance، impôt، CNRC، CNAS، CASNOS، registre، publicité، sponsor، formation، facture، salaire، service"},
	{"name": "أدوات ومعدات العمل", "kind": "fit", "words": "مقص، مسطرة، سكين، سكاكين، مفك، أداة، أدوات، فأرة، لوحة مفاتيح، مطرقة، صندوق أدوات، مفتاح USB، مفتاح واي فاي، cutteur، ciseaux، outil، caisse à outils، souris، clavier، règle، flash disque، clé USB، clé wifi، carte mémoire"},
	{"name": "مستهلكات", "kind": "ex", "to": "tools", "words": "شفرة، شريط لاصق، قفاز، قفازات، مبراة، منظفات، مواد التنظيف، lame، gants، pile، scotch، produits ménage، produit nettoyage، stylo"},
	{"name": "يحدده المبلغ", "kind": "doubt", "to": "2183", "words": "جهاز، أجهزة، معدات، راوتر، كاميرا، هاتف، appareil، équipement، matériel، routeur، router، modem، switch، caméra، téléphone، onduleur، disque dur، perceuse"},
]
# what says how it was paid, not what it is
SILENT = "شراء شرا اقتناء تسبيق تكمله باقي دفعه دفع قسط اول اولي ثاني ثانيه اخير مصاريف مصروف ثمن سعر من في مع علي achat avance acompte tranche versement reste solde paiement frais prix pour de du des la le les un une et a au aux en l d"
LEARNED = 300


@lru_cache(maxsize=8192)
def _plain(word):
	"""One word without its accents, its «ال» and its plural: what two spellings have in common."""
	word = "".join(c for c in unicodedata.normalize("NFD", word.casefold()) if not unicodedata.combining(c))
	word = word.replace("œ", "oe").replace("ى", "ي").replace("ة", "ه").replace("ـ", "")
	for start in ("وال", "بال", "ال", "لل"):
		if word.startswith(start) and len(word) - len(start) > 1:
			return word[len(start):]
	return word[:-1] if len(word) > 3 and word[-1] in "sx" else word


QUIET = {_plain(w) for w in SILENT.split()}


def _words(text):
	"""The written words that say something, in their order: [(as written, plain, comes after «pour» or «de»)]."""
	out, after = [], False
	for w in re.findall(r"[^\W_]+", unicodedata.normalize("NFC", str(text or ""))):
		plain = _plain(w)
		if plain in QUIET or w[0].isdigit() or len(plain) < 2:
			after = after or plain in ("pour", "de", "du", "des")
			continue
		out.append((w, plain, after or w.startswith("لل")))
		after = False
	return out


@lru_cache(maxsize=65536)
def _same(said, known):
	"""0 when it is not the word, 1 when it is, 2 when it is the word behind «لـ»: what the thing is for.
	One letter left out or added is still the word: «مكينة», «machin»."""
	if said == known:
		return 1
	if len(said) > 4 and said[0] in "لوب" and _same(said[1:], known):
		return 2 if said[0] == "ل" else 1
	short, long = sorted((said, known), key=len)
	if len(short) >= 5 and len(long) - len(short) == 1 and short[0] == long[0] and any(long[:i] + long[i + 1:] == short for i in range(1, len(long))):
		return 1
	return 0


def split(text):
	return [w.strip() for w in re.split("[،,]", str(text or "")) if w.strip()]


class Reader:
	"""The lists of the workshop, read once for many lines."""

	def __init__(self, company):
		from atelier import gear
		from atelier.simple import custom_list

		self.company, self.least, self.gear = company, gear.asset_from(), gear.kinds(company)
		self.fit, self.tools, self.soft = gear.fit(company), gear.tools(company), gear.software(company)
		self.numbers, self.phrases = {}, []
		for row in custom_list(LIST):
			account = row.get("account") if row.get("learned") else self._account(row)
			for w in split(row.get("words")):
				self._add(w, row["kind"], account, 2 if row.get("learned") else 1)
		for k in self.gear:
			for w in k["words"]:
				self._add(w, "as", k["name"], 0)

	def _add(self, text, kind, account, rank):
		words = tuple(w[1] for w in _words(text))
		if words:
			self.phrases.append((words, kind, account, rank))

	def _number(self, number, root):
		if (number, root) not in self.numbers:
			self.numbers[number, root] = frappe.db.get_value("Account", dict(company=self.company, account_number=number, root_type=root, is_group=0, disabled=0))
		return self.numbers[number, root]

	def _account(self, row):
		to = row.get("to")
		if row["kind"] == "fit":
			return self.fit
		if row["kind"] in ("as", "doubt"):
			return (to and self._number(to, "Asset")) or self.machine
		return {"tools": self.tools, "soft": self.soft}.get(to) or (to and self._number(to, "Expense")) or (self.material if row["kind"] == "mat" else None)

	@property
	def machine(self):
		return self.gear[0]["name"] if self.gear else None

	@property
	def material(self):
		return next((a for a in (self._number(n, "Expense") for n in ("60171", "60111", "60112")) if a), None)

	def read(self, text, amount=0, learned=True):
		"""The kind and its account, or None when the words do not say. `learned`: with what the manager corrected before."""
		words = _words(text)
		for at in range(len(words)):
			best = None
			for phrase, kind, account, rank in self.phrases:
				if at + len(phrase) > len(words) or rank == 2 and not learned or not all(_same(words[at + i][1], p) for i, p in enumerate(phrase)):
					continue
				if best is None or (len(phrase), rank) > (best[0], best[3]):
					best = (len(phrase), kind, account, rank, _same(words[at][1], phrase[0]) == 2)
			if not best:
				continue
			kind, account = best[1], best[2]
			if kind in ("as", "doubt") and at and (words[at][2] or best[4]):
				return None  # something for a machine, and we do not know what
			if kind == "doubt":
				return dict(kind="as", account=account) if abs(flt(amount)) >= self.least else dict(kind="fit", account=self.fit)
			return dict(kind=kind, account=account)
		return None

	def account_for(self, kind, text, amount=0):
		"""Where a line of this kind goes in the books."""
		for said in (self.read(text, amount), self.read(text, amount, False)):
			if said and said["kind"] == kind and said["account"]:
				return said["account"]
		rent = self._number("6148", "Expense")
		return dict(zip(KINDS, (self.machine, self.fit, self.soft, self.material, rent, self.tools)))[kind]


def typer(company):
	"""What tells the kind a line of the books already has, from its account: (name, number, root)."""
	from atelier import gear

	own = {gear.software(company): "sub", gear.fit(company): "fit"}
	return lambda name, number, root: "as" if root == "Asset" else own.get(name) or next((k for n, k in NUMBERS if str(number or "").startswith(n)), "ex")


def _saved(key):
	"""What the database holds now. The cached value may be older while two windows save at once."""
	return json.loads(frappe.db.get_value("DefaultValue", dict(parent="__default", defkey=key), "defvalue") or "null")


def _save(key, value):
	frappe.db.set_default(key, json.dumps(value, ensure_ascii=False))
	frappe.db.after_commit.add(frappe.defaults.clear_defaults_cache)


def _decided_key(company):
	return "atelier_asset_kept_" + company


def decided(company):
	"""Lines whose kind the manager chose himself: nothing is proposed for them again."""
	return set(_saved(_decided_key(company)) or [])


def decide(company, add=(), drop=()):
	old = decided(company)
	new = (old - set(drop)) | set(add)
	if new != old:
		_save(_decided_key(company), sorted(new))


def mark(company, rows, founding_rows):
	"""`guess` on every line whose words say another kind than the one it has."""
	reader, left = Reader(company), decided(company)
	for r in rows:
		if r.get("type") and r["id"] not in left and r.get("can_edit") and not r.get("counted") and not r.get("order"):
			said = reader.read(r["title"], r["amount"])
			# between two kinds of cost, the account chosen in the window already says more than a word
			if said and said["kind"] != r["type"] and {said["kind"], r["type"]} & {"as", "fit"}:
				r["guess"] = said["kind"]
	for x in founding_rows:
		# what the contractor bought for the shop is named by its own tab of the workbook
		if x.kind in KINDS and not x.via and x.name not in left and not (x.get("entry") and not x.entry.get("can_edit")):
			said = reader.read(x.title, x.amount)
			if said and said["kind"] != x.kind:
				x.guess = said["kind"]


def clean(row, company):
	"""One row of the settings list."""
	kind = row.get("kind") if row.get("kind") in (*KINDS, "doubt") else "ex"
	out = dict(kind=kind, words="، ".join(split(row.get("words")))[:6000])
	if row.get("to"):
		out["to"] = str(row["to"])[:20]
	if row.get("learned") and kind in KINDS:
		account = frappe.db.get_value("Account", dict(name=row.get("account") or "", company=company, is_group=0, disabled=0), ["name", "account_number", "root_type"], as_dict=True)
		if account and typer(company)(account.name, account.account_number, account.root_type) == kind:
			out.update(learned=1, account=account.name)
	return out


def learn(company, text, kind, account, amount=0):
	"""The manager chose: what is written the same way is read so from now on. It stays in the settings list, where he can take it out."""
	from atelier.simple import custom_list

	if kind not in KINDS or not account:
		return
	words = _words(text)[:4]
	if not words:
		return
	said = Reader(company).read(text, amount, False)
	phrase, plain = " ".join(w[0] for w in words), [w[1] for w in words]
	before = _saved("atelier_list_" + LIST)
	before = custom_list(LIST) if before is None else before
	rows = []
	for r in before:
		if r.get("learned"):
			left = [w for w in split(r["words"]) if [x[1] for x in _words(w)] != plain]
			if not left:
				continue
			r = dict(r, words="، ".join(left))
		rows.append(dict(r))
	# back to what the lists say by themselves; and one word they know is too wide to turn round for a single line
	if said and ((said["kind"], said["account"]) == (kind, account) or len(words) == 1):
		if rows != before:
			_save("atelier_list_" + LIST, rows)
		return
	row = next((r for r in rows if r.get("learned") and r.get("account") == account), None)
	if not row:
		name = "من تصحيحاتك: " + frappe.db.get_value("Account", account, "account_name")
		row = dict(name=name[:60], kind=kind, words="", learned=1, account=account)
		rows.append(row)
	row["words"] = "، ".join([*split(row["words"]), phrase][-LEARNED:])
	_save("atelier_list_" + LIST, rows)


def chosen(company, journal, text, amount, account):
	"""After an entry is recorded or corrected by the manager: where he did not take the guess, remember his choice."""
	if guess(text, amount) == account:
		return
	row = frappe.db.get_value("Account", account, ["account_number", "root_type"], as_dict=True)
	learn(company, text, typer(company)(account, row.account_number, row.root_type), account, amount)
	decide(company, add=[journal])


@frappe.whitelist()
def guess(text, amount=0):
	"""While the description is typed: the account to propose, among those this user may choose."""
	from atelier import api, costing, expenses

	offered = expenses.options()
	accounts, company = offered["accounts"], api._company()
	try:
		amount = flt(amount)
	except ValueError:
		amount = 0
	reader = Reader(company)
	allowed = {a["name"] for a in accounts} | ({k["name"] for k in reader.gear} if offered.get("partners") else set())
	said = reader.read(text, amount)
	if said and said["kind"] != "ex" or said and said["account"] in allowed:
		return said["account"] if said["account"] in allowed else ""
	plain = [w[1] for w in _words(text)]
	known = costing.kinds()
	has = lambda w: bool(w) and all(any(_same(s, p[1]) for s in plain) for p in w)
	found = next((a["name"] for a in accounts if any(has(_words(w)) for w in known.get(a["name"], {}).get("words") or [])), None)
	by_name = next((a["name"] for a in accounts if any(len(w[1]) > 2 and w[1] not in ("محل", "اخري", "ورشه") and has([w]) for w in _words(a["account_name"]))), None)
	# a service with no account of its own goes with the other purchases
	return found or by_name or next((a["name"] for a in accounts if said and str(a["account_number"]) == "6078"), "")
