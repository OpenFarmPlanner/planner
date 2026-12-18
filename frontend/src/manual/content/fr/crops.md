Sous **Mes cultures**, vous gérez les cultures que vous produisez avec leurs propriétés principales : espacements, durées de culture, pépinière, densité de semis et rendements. Le plan de culture, le calendrier de culture, le besoin en semences et le besoin en plants calculent avec ces données.

## Cultures et variétés

1. Ajoutez une culture avec l’icône plus ou reprenez-en une de la [bibliothèque de cultures](manual:crops#bibliotheque-de-cultures).
2. Sélectionnez une culture dans la liste pour consulter et modifier ses détails.
3. Ajoutez des **variétés** à une culture. Ce que vous ne saisissez pas pour une variété est repris de la culture.

Le menu de la culture propose d’autres actions, comme les versions, l’export ou la suppression.

## Périodes saisonnières

Les périodes de **pépinière**, de **semis direct** et de **plantation** indiquent les décades ou les semaines habituelles de l’année. Elles servent d’indications pour la planification des séries.

- Vous pouvez limiter une période à un environnement de culture : plein champ, tunnel ou serre. Les séries sur les parcelles de cet environnement utilisent alors ces périodes, sinon les périodes générales.
- La **durée de récolte** compte les jours entre le début et la fin de récolte d’une série.

## Rotation et association de cultures

Sous **Propriétés de rotation des cultures**, vous définissez la **famille botanique** et le **délai de retour**. Le sélecteur couvre toutes les familles de plantes vasculaires reconnues : les familles courantes apparaissent en premier et vous pouvez rechercher par nom local ou scientifique. Le délai de retour est le nombre d’années sans cette famille botanique sur la même planche. Sans valeur propre, la valeur par défaut de la famille botanique s’applique ; si une famille n’a pas de valeur par défaut, le délai de retour reste non défini tant que vous n’en saisissez pas un.

La planification utilise les bons et mauvais voisins d’une culture pour vérifier l’association de cultures sur une même planche.

## Cultures pluriannuelles

- Le **Type de planification** détermine comment les nouvelles séries d’une culture sont planifiées : **Culture à cycle unique** ou **Culture permanente**, qui reste plusieurs années sur la planche. Le **Cycle de vie** (annuelle, bisannuelle, vivace) n’est qu’une information botanique. Si vous modifiez le type de planification, les séries existantes conservent le leur. La bibliothèque de cultures peut indiquer un **Type de planification recommandé** ; il sert de valeur de départ à l’import.
- Si une période de récolte se termine avant de commencer, elle se poursuit l’année suivante.
- Le **délai avant la première récolte** commence à la plantation. Avec 0 ou un champ vide, la récolte est possible dès la plantation.
- Planifiez les arbres et arbustes comme plantes individuelles dans la vue [graphique](manual:graphic).

## Modèles de tâches et tâches récurrentes

Sous **Modèles de tâches** sur une culture, vous définissez les opérations d’entretien qui seront générées automatiquement comme tâches individuelles dans la **Vue d’ensemble** pour chaque série de cette culture :

1. Choisissez **Ajouter un modèle** sur la culture et saisissez un **Titre** ainsi qu’une description facultative.
2. Choisissez l’**Événement de référence** (**Commencer les semis en pépinière**, **Semis direct**, **Repiquer**, **Commencer la récolte** ou **Terminer la récolte**) et le **Décalage en jours** (les valeurs négatives se placent avant l’événement, les positives après, de −3650 à 3650 jours).
3. Pour des travaux répétés — comme un binage ou un égourmandage hebdomadaire — cochez **Répéter**, saisissez l’**Intervalle en jours** et choisissez sous **Répéter jusqu’à** soit un **Nombre de tâches** fixe (jusqu’à 1000 par modèle et par série), soit une répétition jusqu’à **Commencer la récolte** ou **Terminer la récolte**.

Chaque occurrence est créée comme une tâche distincte que vous pouvez cocher ou décaler indépendamment. Si vous supprimez un modèle par la suite, les tâches déjà terminées et les dates modifiées manuellement sont conservées.

## Bibliothèque de cultures

La bibliothèque de cultures contient des cultures entretenues par la communauté, utilisables par tous les projets.

- **Importer** : reprendre une culture dans votre projet comme copie propre.
- **Reprendre de la bibliothèque** : lorsqu’une culture importée change dans la bibliothèque, vous le voyez sur votre culture et décidez quelles valeurs reprendre.
- **Figer** : vous pouvez figer localement vos propres valeurs. Les mises à jour ne les écrasent pas.
- **Modifier plusieurs cultures** : en sélection multiple sous **Mes cultures**, la case à cocher de la barre de sélection sélectionne ou désélectionne toutes les cultures visibles ; une culture sans entrée générale propre indique si ses variétés sont sélectionnées. **Reprendre de la bibliothèque** ouvre une seule boîte de confirmation pour toutes les cultures sélectionnées disposant d’une mise à jour. Les mises à jour sûres et les valeurs manquantes s’appliquent automatiquement, même lorsqu’une variété reprenait jusqu’ici la valeur de sa culture ; les valeurs que la bibliothèque n’a jamais eues restent inchangées. Les valeurs figées restent protégées et, en cas de conflit, vous choisissez une stratégie globale ou décidez individuellement. **Supprimer** et **Utiliser la couleur de la culture** sous **Plus d'actions** s’appliquent aussi à la sélection.
- **Partager** : **Partager dans la bibliothèque** publie votre propre culture ou vos améliorations. Les contributions partagées apparaissent dans la bibliothèque dès qu'un modérateur les a approuvées. Vous recevez la décision par notification, accompagnée du retour de la modération le cas échéant. La modération peut aussi n'appliquer qu'une partie de vos valeurs ; la notification indique alors ce qui a été appliqué et ce qui ne l'a pas été. Seule la durée de croissance est obligatoire pour publier (pour les cultures vivaces, la fenêtre de récolte annuelle suffit) ; si elle manque, saisissez-la directement dans le dialogue de publication ; elle est aussi enregistrée dans votre culture lors de la publication. Si l'espèce cultivée compte déjà un nom de variété proche (par exemple « Nantaise 2 » et « Nantaise 2/Milan ») ou si la variété porte le nom de l'espèce cultivée, le dialogue de publication le signale : vous pouvez vous lier à la fiche existante ou expliquer, facultativement, pourquoi votre variété est distincte. L'indication ne bloque rien, mais la modération examine alors toujours la variété.
- **Contribuer** : lorsqu’une culture liée diffère de sa fiche, **Contribuer à la bibliothèque** vous permet de choisir les valeurs à partager. Toutes les autres valeurs restent uniquement dans votre projet. Les valeurs qu’une variété reprend seulement de sa culture ne sont pas partagées comme valeurs de la variété ; la bibliothèque les complète à partir de la fiche générale. Si vous modifiez encore une culture alors que votre proposition est en cours d'examen, **Mettre à jour la proposition** met à jour cette même proposition ouverte sans créer de doublon, et les valeurs inchangées ne sont pas envoyées.
- **Mes contributions** : via le bouton **Mes contributions** en haut de la bibliothèque de cultures (également accessible depuis les notifications de contribution et le badge **Proposition en cours d'examen**), vous retrouvez toutes vos contributions avec leur statut, les différences champ par champ, la décision par champ et le retour de la modération. Vous pouvez retirer une contribution en attente après confirmation. Lorsqu’une fiche est retirée de la bibliothèque de cultures, les propositions en attente associées se ferment automatiquement (les vôtres comme **Retirée**, celles d’autres contributeurs comme **Fermée** avec notification). Les administrateurs de projet peuvent en outre basculer en lecture seule sur **Contributions de ce projet** ; les contributions soumises depuis d’autres projets restent privées. Le lien **Retour à la bibliothèque de cultures** en haut de la vue vous y ramène.
- **Sources et protection** : les valeurs vérifiées et consolidées affichent directement sous le champ leur source, leur statut et leur périmètre éventuel. Les valeurs protégées (y compris celles qu’une variété hérite de sa fiche générale) ne peuvent être modifiées que par une proposition soumise à modération ; une modification ne transfère jamais automatiquement une ancienne source sur une nouvelle valeur. Lors d’une publication, d’une synchronisation ou d’un lien avec partage de valeurs, vous pouvez indiquer d’un geste, sous **Indiquer une source (facultatif)**, d’où viennent les valeurs (expérience personnelle, ouvrage / fiche technique, semencier ou autre) et ajouter au besoin une précision et un lien ; **Ajouter une source pour certaines valeurs** permet d’indiquer une autre source pour des valeurs choisies. Votre source apparaît sans nom tant que vous n’avez pas défini de nom public ; cette indication est facultative, ne change pas si les valeurs sont publiées directement ou soumises à vérification, et reste non vérifiée tant qu’un modérateur ne la confirme pas. Les modérateurs gèrent le statut, les sources et la protection par groupe de champs via **Sources et protection** ou lors de l’examen des propositions.
- **Approuver ensemble** : sur la page de modération, les modérateurs filtrent les contributions ouvertes par personne, type, culture et date de soumission, les sélectionnent avec les cases à cocher (la case de l’en-tête sélectionne toutes celles affichées) et ouvrent un résumé avec **Approuver les contributions sélectionnées**. Au maximum 50 sont approuvées à la fois, et seulement les contributions sans décision en attente, chacune dans l’état affiché. Les contributions avec des conflits, des valeurs protégées, d’autres propositions ouvertes ou sans état de départ restent ouvertes pour un examen individuel. Le résultat indique pour chaque contribution si elle a été approuvée, ignorée ou a échoué. La liste nomme chaque contribution d'après l'espèce de culture dans votre langue ; si le nom enregistré diffère, une petite ligne **Original :** indique le nom et la langue. Le filtre Culture regroupe les contributions d'une même espèce quelle que soit la langue.
- **Annuler ou rouvrir un refus** : si vous refusez une contribution par erreur lors de l’examen individuel, cliquer aussitôt sur **Annuler** dans la bannière de confirmation la remet en attente (y compris le brouillon masqué d’une nouvelle fiche) et évite d’envoyer une notification de refus trompeuse. Une fois la bannière fermée, passez la liste des contributions sur **Refusées** puis utilisez **Rouvrir** pour la remettre **En attente** sans envoyer de nouvelle notification (une notification de refus non lue est supprimée silencieusement).
- **Messages sur les contributions** : si la modération a besoin de plus d’informations avant de décider, elle utilise **Poser une question** dans la fenêtre d’examen ; la contribution reste ouverte et garde sa place dans la liste, et sa ligne affiche **Question en attente**. Vous recevez la question et son texte en notification et y répondez dans **Mes contributions**, dans la contribution, avec **Répondre** (aussi après une décision, même sans retour). La conversation affiche les questions, les réponses et le retour de la modération dans l’ordre chronologique ; seuls vous et la modération la voyez. Une réponse ne change ni le statut ni les valeurs. Les messages sont du texte brut de 2000 caractères au maximum et ne peuvent être ni modifiés ni supprimés ; après cinq messages d’affilée, la modération répond d’abord. Pour les contributions retirées, fermées ou fusionnées, la conversation est en lecture seule. Les modérateurs trouvent les contributions ayant reçu une réponse avec **Réponse reçue** et dans la vue **Nouvelles réponses**, où ils répondent, utilisent **Marquer comme traité** ou rouvrent une contribution refusée avec **Rouvrir**. Les contributions avec une question en attente ou une nouvelle réponse ne sont pas approuvées ensemble.

Seuls les modérateurs peuvent modifier directement les fiches de la bibliothèque. Les autres contribuent à partir de leurs propres cultures ; le bouton **Modifier** reste désactivé pour eux.

Chaque modification dans la bibliothèque est enregistrée comme version. Sous **Discussions**, vous échangez avec d’autres à propos d’une fiche.

> L’icône à côté d’une culture indique son état : pas encore partagée, à jour, version plus récente dans la bibliothèque, différente de la bibliothèque ou en attente de validation.

## Importer et exporter des cultures

**Import/Export** échange des cultures sous forme de tableau. Les détails se trouvent sous [Import et export](manual:import-and-export).
