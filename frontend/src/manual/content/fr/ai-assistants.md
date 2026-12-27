Avec un assistant d’IA comme Claude ou ChatGPT, vous travaillez sur votre projet en langage courant : vous posez des questions sur vos cultures et vos séries, vous lui faites proposer des planches ou créer des séries planifiées. L’assistant se connecte via le Model Context Protocol (MCP), un standard ouvert pour ce type de connexion. OpenFarmPlanner n’exploite pas de modèle d’IA propre ; le modèle appartient à l’assistant que vous connectez.

## Ce que peut faire un assistant

- **Lire :** consulter et rechercher les cultures, la bibliothèque de cultures, les sites, parcelles, planches, saisons, séries, tâches, fournisseurs et semences de votre projet.
- **Contrôler :** proposer des planches adaptées avec surface libre et contrôler la rotation des cultures et les périodes.
- **Modifier :** selon les autorisations, créer et modifier des cultures, reprendre des fiches de la bibliothèque de cultures, ainsi que créer et modifier des séries planifiées.

Une connexion vaut pour les projets que vous sélectionnez, chacun avec sa propre autorisation. Avec plusieurs projets connectés, l’assistant indique le projet à chaque demande ; il peut consulter la liste des projets connectés. Il peut lire les paramètres du projet (région, devise, dimensions par défaut des planches, modèle de saison et règles des successions) mais pas les modifier. Les membres, les invitations, les paramètres du compte et l’administration du projet restent fermés aux assistants.

## Connecter

L’adresse du serveur figure sous **Paramètres du compte → Accès à l’API**, à côté de **URL du serveur MCP**, par exemple `https://openfarmplanner.org/api/mcp`.

1. Ajoutez dans votre assistant un connecteur personnalisé avec cette adresse. Dans Claude Code, cette commande suffit :

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. L’assistant ouvre la connexion à OpenFarmPlanner. Connectez-vous si ce n’est pas déjà fait.
3. Sous **Sélectionner les projets**, choisissez les projets et les **Autorisations** de chacun. **Lecture** est présélectionné ; si vous n’avez qu’un projet, il est déjà sélectionné. Avec **Ajouter automatiquement les nouveaux projets que je crée**, les projets que vous créez plus tard sont ajoutés avec **Lecture** ; les projets auxquels vous êtes invité ne le sont pas.
4. Confirmez avec **Autoriser l’accès**. **Refuser** annule ; aucune donnée n’est alors transmise.

Les programmes qui ne prennent pas en charge cette connexion peuvent utiliser à la place un jeton API, que vous créez sur la même page.

## Autorisations

| Autorisation | Ce que l’assistant peut faire |
| --- | --- |
| **Lecture** | Lire les données du projet et lancer des contrôles. Il ne peut rien modifier. |
| **Lecture et écriture** | En plus, créer et modifier des cultures, reprendre des fiches de la bibliothèque de cultures, importer des cultures ainsi que créer et modifier des séries planifiées. |
| **Lecture, écriture et suppression** | En plus, supprimer et restaurer des cultures. |

Choisissez la plus petite autorisation qui suffit pour vos questions. Vous pouvez modifier les projets et les autorisations plus tard sans reconnecter l’assistant (voir ci-dessous).

### Séries

Avec **Lecture et écriture**, un assistant connecté peut créer des séries planifiées dans des saisons existantes, 50 au maximum à la fois. Auparavant, il voit les mêmes contrôles que vous lors de la planification : planches adaptées avec surface libre, rotation des cultures et périodes. Si une planche est trop pleine, rien n’est créé ; les indications de rotation ou de période ne bloquent pas. Sur les séries planifiées, il peut modifier la planche, la date de plantation, les dates de récolte prévues, le mode de culture, la méthode de culture, la surface et les notes, si la série n’a pas changé depuis sa lecture ; la surface de la planche est toujours contrôlée. Les séries avec des travaux saisis, des plantes individuelles ou une surface dessinée restent à modifier par vous. Un assistant ne crée ni saisons, ni dates réelles, ni historique, et ne supprime pas de séries. Chaque appel apparaît dans l’**Historique des versions** comme une seule entrée avec votre nom et la connexion (par exemple « Par Martin via Claude ») et peut y être annulé en une étape.

### File de modération

Si vous modérez la bibliothèque de cultures, la connexion propose aussi **Lire la file de modération**. Cette option est désactivée et s’applique à toute la connexion, quelles que soient les autorisations de ses projets. L’assistant peut alors lister et ouvrir les contributions en attente pour un examen technique : valeurs proposées et actuelles, sources, doublons possibles et décisions passées. Il ne peut rien approuver, refuser ni fusionner ; c’est vous qui décidez dans l’application. Les noms et les niveaux de confiance des contributeurs et des modérateurs ne sont pas transmis, pas plus que les notes : les contributeurs apparaissent uniquement sous la forme « contributor_1 », « contributor_2 », etc., accompagnés de leur paramètre de langue explicite (ou vide s’il n’est pas enregistré), et lorsqu’une note existe, l’assistant vous renvoie à l’application. Vous activez ou désactivez cet accès dans **Modifier la connexion** ; il prend fin dès que vous ne modérez plus.

Avec l'accès à la file, vous pouvez aussi activer **Ajouter des suggestions de décision** (également dans **Modifier la connexion** ; couper l'accès à la file y met fin aussi). L'assistant peut alors joindre une suggestion à une contribution en attente : approuver, refuser ou incertain, avec une courte justification et, en option, des sources, une décision par groupe de champs et un brouillon du retour. Lorsqu'une suggestion d'approbation écarte au moins un groupe de champs, l'application l'affiche comme **Suggestion de l'IA : Approuver en partie** ; lors de l'approbation groupée, les approbations partielles, refus et suggestions incertaines en cours sont décochés par défaut. Une nouvelle suggestion remplace la précédente. La suggestion ne modifie pas la contribution et n'envoie aucune notification ; la personne qui l'a soumise ne la voit jamais. Vous seul pouvez approuver ou refuser dans l'application. Lorsque vous reprenez une suggestion de refus avec **Reprendre la suggestion de l'IA**, tous les groupes de champs refusables individuellement passent à **Ne pas appliquer** et **Refuser** devient le bouton mis en avant ; repasser un groupe sur **Appliquer** rétablit l'affichage habituel. Si vous décidez ensuite contre la suggestion reprise alors que le brouillon du retour est inchangé, l'application demande confirmation (**Modifier le retour** ou **Envoyer quand même**). Si la suggestion a été mise à jour entre-temps, le premier clic affiche la nouvelle version avec un message et le second remplit le formulaire. Après une validation individuelle complète ou partielle dans le navigateur (hors validations groupées, lots de modifications confirmés, restaurations de version ou corrections d’espèce), vous pouvez annuler la décision pendant 12 secondes avec **Annuler** ; la notification est retenue jusque-là et une validation annulée est retirée des statistiques de suggestions.

### Préparer des modifications de la bibliothèque de cultures (jeton d'API)

Si vous modérez la bibliothèque de cultures, vous pouvez activer **Préparer des modifications de la bibliothèque de cultures** en créant un jeton d'API avec **Lecture et écriture** ou plus. Un tel jeton doit avoir une date d'expiration dans 365 jours au plus (90 jours sont présélectionnés) ; il reste valable jusqu'à la fin de ce jour et une notification dans l'application vous avertit sept jours avant son expiration. Un outil peut alors modifier les fiches de la bibliothèque, corriger l'espèce cultivée d'une fiche et lire ses **Versions**. Rien n'est publié : toutes les modifications d'un jeton sont regroupées en un lot en haut de **Contributions à la bibliothèque de cultures**, et les réponses à l'outil indiquent que la modification attend une confirmation. Tout modérateur, vous compris, ouvre le lot avec **Tout examiner**, voit les anciennes et nouvelles valeurs avec leurs sources, peut désélectionner certaines modifications et applique le reste avec **Tout confirmer**. Les modifications en conflit ou dépassées, les valeurs protégées, vérifiées ou consolidées et les questions en suspens restent dans le lot avec leur motif ; vous en décidez une par une. **Abandonner** retire les modifications restantes de votre propre lot. Les **Versions** indiquent par quel jeton une modification est arrivée, qui l'a préparée et qui l'a confirmée. Ne confiez ce jeton qu'à des outils de confiance ; il cesse d'agir dès que vous ne modérez plus.

Avec un tel jeton, un outil peut aussi créer et modifier des **Modifications d'espèces cultivées** en brouillon, associer leurs fiches et lire l'aperçu ; il n'y voit pas les noms des autres projets. **Appliquer**, **Annuler la modification** et **Abandonner le brouillon** restent dans l'application.

## Déconnecter

Sous **Paramètres du compte → Accès à l’API**, **Connexions MCP (OAuth)** liste chaque connexion avec ses projets et ses autorisations. **Modifier** ouvre **Modifier la connexion** : vous y changez les projets, les autorisations et l’ajout automatique des nouveaux projets ; **Enregistrer** s’applique dès la prochaine demande de l’assistant. Si vous accordez plus qu’avant, vous voyez la même indication sur le transfert de données que lors de la connexion. **Révoquer** met fin immédiatement à une connexion ; l’assistant ne peut ensuite plus accéder à aucun de ses projets. Si vous êtes retiré d’un projet ou le quittez, l’accès à ce projet prend fin automatiquement ; les autres projets de la connexion restent connectés.

## Protection des données

Les données des projets sélectionnés sont transmises à l’assistant connecté et à son fournisseur dans la limite de l’autorisation accordée pour chacun. Les adresses e-mail des autres membres du projet n’en font pas partie : les membres apparaissent uniquement avec leur nom. Le fournisseur traite les données selon sa propre politique de confidentialité ; les détails figurent dans notre politique de confidentialité.

## Exemples de questions

- « Quelles cultures sont sur quelles planches pendant la saison 2027 ? »
- « Quelles planches ont encore de la place pour 200 plants de laitue en mai ? »
- « Contrôle la rotation si je mets des pommes de terre sur la planche 3. »
- « La bibliothèque de cultures contient-elle de la betterave ? Reprends-la dans mon projet. »
- « Crée trois séries de radis à deux semaines d’intervalle pendant la saison 2027. »

## Détails techniques

La [documentation technique MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) décrit les points de terminaison, la connexion et tous les outils.
