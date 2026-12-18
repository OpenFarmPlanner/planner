Vos données vous appartiennent. Vous pouvez les télécharger à tout moment sous forme de tableau et importer des cultures depuis des tableaux.

## Exporter des tableaux

La plupart des pages ont un bouton **Exporter le tableau** à côté du tableau :

1. Choisissez **Exporter le tableau**.
2. Choisissez l’étendue : **Vue actuelle (filtrée)** ou **Toutes les lignes du tableau**.
3. Choisissez le format : OpenDocument (.ods), Excel (.xlsx) ou CSV.

Vous pouvez notamment exporter le plan de culture, les surfaces de culture, les sites, les cultures, les récoltes, les tâches, les fournisseurs ainsi que les besoins en semences et en plants. Les en-têtes de colonnes et les dates suivent la langue de l’application. Le nom du fichier commence par le nom du projet et se termine par la date d’export.

## Exporter et importer des surfaces de culture

Sur la page **Surfaces de culture**, vous pouvez exporter les sites, parcelles et planches en **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, puis les réimporter :

1. Choisissez **Importer des surfaces de culture** à côté du tableau (ou dans le menu de l’espace de travail sur mobile).
2. Si besoin, téléchargez un modèle avec exemples (**ODS**, **XLSX**, **CSV** ou **JSON**) et modifiez-le dans LibreOffice, Excel ou un éditeur de texte.
3. Choisissez le fichier. Sites, parcelles et planches peuvent apparaître dans n’importe quel ordre ; les conditions de site vides restent héritées.
4. L’aperçu indique le projet cible, la saison active, les nouvelles surfaces, les entrées inchangées ignorées ainsi que les conflits ou erreurs éventuels. Confirmez avec **Importer**.

Les surfaces existantes identiques sont ignorées ; les écarts sont signalés comme conflits sans écraser vos données. Un import terminé peut être annulé en une seule étape depuis l’**Historique des versions**.

Un nouveau projet contient un site vide portant le nom du projet. Si votre fichier apporte ses propres sites et que vous n’avez jamais utilisé ce site, l’aperçu affiche une case à cocher (cochée par défaut) : « Le site vide « … » sera remplacé par les sites du fichier. » Décochez-la pour conserver le site. Le remplacement fait partie de l’import et est annulé avec lui.

## Exporter et importer des plans de culture

Sur la page **Plans de culture**, vous pouvez exporter la vue actuelle, la saison active ou toutes les saisons au format **OpenDocument (.ods)**, **Excel (.xlsx)**, **CSV** ou **JSON**, puis les réimporter :

1. Choisissez **Importer des plans de culture** à côté du tableau (ou directement depuis l’état vide).
2. Si besoin, téléchargez un modèle avec exemples (**ODS**, **XLSX**, **CSV** ou **JSON**) et modifiez-le dans LibreOffice, Excel ou un éditeur de texte. Les en-têtes sont reconnus dans toutes les langues prises en charge.
3. Choisissez le fichier. Sans indication de saison, toutes les lignes vont dans la saison active. Pour importer plusieurs saisons à la fois, utilisez une colonne **Saison** ou une feuille par saison (voir ci-dessous). Les saisons manquantes ne sont créées qu’après votre confirmation explicite. Importez la **saison la plus ancienne en premier**.
4. Résolvez les cultures ou planches inconnues ou ambiguës directement dans l’aperçu (choisir une cible ou ignorer ces lignes) ; chaque choix s’applique à toutes les lignes ayant la même valeur source. Les erreurs ne bloquent que leur propre ligne.

### Ce dont le fichier a besoin

- **Par ligne :** une planche (ou **ID planche**), une culture (ou **ID culture**) et au moins une date de semis/plantation, prévue (**Date prévue de semis/plantation**) ou réelle (**Date réelle de semis/plantation**). Site, parcelle, variété, mode de culture, surface, part de planche, dates de récolte et notes sont facultatifs.
- **Plusieurs saisons, option 1 :** une colonne **Saison** avec la saison dans chaque ligne.
- **Plusieurs saisons, option 2 :** dans un classeur ODS ou XLSX, une feuille par saison, nommée d’après la saison, par exemple `2025` ou `2025/26`. Le nom de la feuille ne compte que si le fichier n’a pas de colonne de saison ; les feuilles portant un autre nom vont dans la saison active.
- **Format de saison :** l’année (`2025`), le nom d’une saison existante ou, pour les saisons à cheval sur le nouvel an, `2025/26`, `2025-2026` ou `25/26`.
- **Format de date :** `2025-05-10`, `10.05.2025`, `10/05/2025` (jour en premier) ou de vraies cellules de date. Tout autre texte de date est signalé comme erreur de ligne.

### Quelles lignes deviennent de l’historique

OpenFarmPlanner le décide automatiquement, ligne par ligne ; il n’existe pas de réglage par saison ou par ligne. Une ligne est importée comme historique si au moins une de ces conditions est remplie :

1. Sa saison est déjà terminée.
2. Elle ne contient que des dates réelles, sans date prévue de semis/plantation.
3. La date de semis/plantation et la fin de récolte sont toutes deux dans le passé. Si le fichier n’indique pas de fin de récolte, elle est estimée d’après les durées de croissance et de récolte de la culture.

Les lignes d’historique ne génèrent **aucune tâche ouverte** et **aucun besoin en semences ou plants**, et les remarques de rotation ou de capacité restent purement informatives. Leurs dates prévues sont enregistrées comme **dates réelles** (semis, plantation et récolte) et ne sont plus des dates prévues. Dans le tableau des plans de culture, vous les voyez donc dans les affichages **Réelles** et **Réelles ou prévues**. Dans **Prévues**, les cellules de date de ces lignes restent vides mais marquées ; survolez-les, placez-y le focus ou appuyez longuement pour voir la date réelle enregistrée. Sur un téléphone, la carte affiche directement la date réelle. L’aperçu de l’import cite ces affichages dans son message.

**Cultures antérieures à votre première saison :** une ligne ne comportant que des dates réelles, dont la date réelle de semis ou de plantation précède votre première saison, est rattachée à la première saison et garde sa date. Une saison créée par le même import compte aussi comme première saison ; aucune saison antérieure n’est créée pour une telle ligne. L’aperçu indique la saison et la raison. Si une culture vivace a déjà dépassé sa durée productive habituelle, l’aperçu le signale aussi ; si elle est toujours en place, saisissez sa date de fin de culture dans **Détails de la série** après l’import. Le résultat est la même série que celle obtenue en saisissant la ligne avec sa date réelle dans le tableau. Les lignes dont la date prévue est hors de leur saison restent des erreurs.

Les doublons (même saison, culture, planche et date de plantation) sont ignorés. Un import confirmé peut être annulé en une seule étape depuis l’**Historique des versions**, y compris les saisons créées.

## Exporter des cultures

Sous **Cultures → Import/Export**, vous exportez la culture actuelle ou toutes les cultures :

- **Excel**, **OpenDocument** ou **CSV (.zip)** pour les modifier dans un tableur.
- **JSON** pour échanger des données de culture entre projets sans perte.

## Importer des cultures

1. Ouvrez **Cultures → Import/Export** et choisissez **Importer depuis un fichier**.
2. Si besoin, téléchargez le modèle, remplacez les lignes d’exemple et complétez-le dans LibreOffice, Excel ou un autre tableur.
3. Choisissez le fichier. Les formats OpenDocument (.ods), Excel (.xlsx), CSV (.csv ou .zip) et JSON sont pris en charge.
4. L’aperçu montre comment chaque valeur a été reconnue. Lancez ensuite l’import avec **Lancer l’import**.

Les lignes en double avec le même nom et la même variété sont ignorées ; seule la première ligne compte.

## Télécharger toutes vos données

Sous **Paramètres du compte → Confidentialité et export des données**, **Télécharger mes données** télécharge une copie de vos données de compte, de projet et de bibliothèque de cultures dans un fichier JSON.

## Interface de programmation

OpenFarmPlanner dispose d’une API documentée. Créez votre propre clé d’accès pour les scripts, l’automatisation et les agents d’IA sous **Paramètres du compte → Accès à l’API**.

### Connecter des clients d’IA externes via MCP

Vous pouvez connecter des clients d’IA externes compatibles (tels que ChatGPT, Claude ou d’autres clients MCP) à un seul projet via le point de terminaison MCP distant (`/api/mcp`). La connexion utilise OAuth 2.1 avec consentement explicite pour un projet et un niveau d’autorisation (**Lecture**, **Lecture et écriture** ou **Lecture, écriture et suppression**) ; les clients compatibles peuvent aussi utiliser un jeton API de projet.

Les données du projet sélectionné sont transmises au client d’IA externe dans la limite des droits accordés. Les adresses e-mail des autres membres du projet n’en font pas partie : les membres apparaissent uniquement avec leur nom. Vous pouvez mettre fin immédiatement à toute connexion MCP ou à tout jeton API sous **Paramètres du compte → Accès à l’API** avec **Révoquer**.

Avec **Lecture et écriture**, un client connecté peut créer des séries planifiées dans des saisons existantes, 50 au maximum à la fois. Auparavant, il voit les mêmes contrôles que vous lors de la planification : planches adaptées avec surface libre, rotation des cultures et périodes. Si une planche est trop pleine, rien n’est créé ; les indications de rotation ou de période ne bloquent pas. Sur les séries planifiées, il peut modifier la planche, la date de plantation, les dates de récolte prévues, le mode de culture, la surface et les notes, si la série n’a pas changé depuis sa lecture ; la surface de la planche est toujours contrôlée. Les séries avec des travaux saisis, des plantes individuelles ou une surface dessinée restent à modifier par vous. Un client ne crée ni saisons, ni dates réelles, ni historique, et ne supprime pas de séries. Chaque appel apparaît dans l’**Historique des versions** comme une seule entrée avec votre nom et la connexion (par exemple « Par Martin via Claude ») et peut y être annulé en une étape.
