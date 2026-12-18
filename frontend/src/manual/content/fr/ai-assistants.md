Avec un assistant d’IA comme Claude ou ChatGPT, vous travaillez sur votre projet en langage courant : vous posez des questions sur vos cultures et vos séries, vous lui faites proposer des planches ou créer des séries planifiées. L’assistant se connecte via le Model Context Protocol (MCP), un standard ouvert pour ce type de connexion. OpenFarmPlanner n’exploite pas de modèle d’IA propre ; le modèle appartient à l’assistant que vous connectez.

## Ce que peut faire un assistant

- **Lire :** consulter et rechercher les cultures, la bibliothèque de cultures, les sites, parcelles, planches, saisons, séries, tâches, fournisseurs et semences de votre projet.
- **Contrôler :** proposer des planches adaptées avec surface libre et contrôler la rotation des cultures et les périodes.
- **Modifier :** selon les autorisations, créer et modifier des cultures, reprendre des fiches de la bibliothèque de cultures, ainsi que créer et modifier des séries planifiées.

Une connexion vaut toujours pour un seul projet. Les membres, les invitations, les paramètres du compte et l’administration du projet restent fermés aux assistants.

## Connecter

L’adresse du serveur figure sous **Paramètres du compte → Accès à l’API**, à côté de **URL du serveur MCP**, par exemple `https://openfarmplanner.org/api/mcp`.

1. Ajoutez dans votre assistant un connecteur personnalisé avec cette adresse. Dans Claude Code, cette commande suffit :

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. L’assistant ouvre la connexion à OpenFarmPlanner. Connectez-vous si ce n’est pas déjà fait.
3. Choisissez le **Projet** et les **Autorisations**. **Lecture** est présélectionné.
4. Confirmez avec **Autoriser l’accès**. **Refuser** annule ; aucune donnée n’est alors transmise.

Les programmes qui ne prennent pas en charge cette connexion peuvent utiliser à la place un jeton API, que vous créez sur la même page.

## Autorisations

| Autorisation | Ce que l’assistant peut faire |
| --- | --- |
| **Lecture** | Lire les données du projet et lancer des contrôles. Il ne peut rien modifier. |
| **Lecture et écriture** | En plus, créer et modifier des cultures, reprendre des fiches de la bibliothèque de cultures, importer des cultures ainsi que créer et modifier des séries planifiées. |
| **Lecture, écriture et suppression** | En plus, supprimer et restaurer des cultures. |

Choisissez la plus petite autorisation qui suffit pour vos questions. Pour changer d’autorisation, révoquez la connexion et connectez à nouveau l’assistant.

### Séries

Avec **Lecture et écriture**, un assistant connecté peut créer des séries planifiées dans des saisons existantes, 50 au maximum à la fois. Auparavant, il voit les mêmes contrôles que vous lors de la planification : planches adaptées avec surface libre, rotation des cultures et périodes. Si une planche est trop pleine, rien n’est créé ; les indications de rotation ou de période ne bloquent pas. Sur les séries planifiées, il peut modifier la planche, la date de plantation, les dates de récolte prévues, le mode de culture, la surface et les notes, si la série n’a pas changé depuis sa lecture ; la surface de la planche est toujours contrôlée. Les séries avec des travaux saisis, des plantes individuelles ou une surface dessinée restent à modifier par vous. Un assistant ne crée ni saisons, ni dates réelles, ni historique, et ne supprime pas de séries. Chaque appel apparaît dans l’**Historique des versions** comme une seule entrée avec votre nom et la connexion (par exemple « Par Martin via Claude ») et peut y être annulé en une étape.

## Déconnecter

Sous **Paramètres du compte → Accès à l’API**, **Connexions MCP (OAuth)** liste chaque connexion avec son projet et son autorisation. **Révoquer** met fin immédiatement à une connexion ; l’assistant ne peut ensuite plus accéder au projet. Si vous êtes retiré d’un projet, vos connexions à ce projet prennent fin automatiquement.

## Protection des données

Les données du projet sélectionné sont transmises à l’assistant connecté et à son fournisseur dans la limite de l’autorisation accordée. Les adresses e-mail des autres membres du projet n’en font pas partie : les membres apparaissent uniquement avec leur nom. Le fournisseur traite les données selon sa propre politique de confidentialité ; les détails figurent dans notre politique de confidentialité.

## Exemples de questions

- « Quelles cultures sont sur quelles planches pendant la saison 2027 ? »
- « Quelles planches ont encore de la place pour 200 plants de laitue en mai ? »
- « Contrôle la rotation si je mets des pommes de terre sur la planche 3. »
- « La bibliothèque de cultures contient-elle de la betterave ? Reprends-la dans mon projet. »
- « Crée trois séries de radis à deux semaines d’intervalle pendant la saison 2027. »

## Détails techniques

La [documentation technique MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) décrit les points de terminaison, la connexion et tous les outils.
